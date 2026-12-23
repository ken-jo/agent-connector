/** Local-only Vault. Only metadata is kept on disk. The native keystore owns values. */
import { initialPolicy, validInterval, VaultError, VaultProtection, type Policy } from "./protection.js";
import type { DeviceCheck } from "./device-auth.js";
export { VaultError } from "./protection.js";
import { expired, kindLabels, validDetails, type KeyDetails } from "./details.js";
import { isProvider, operationFor, providerLabel, type ProviderId } from "./providers.js";
import { apiHost, parseApi, validApi, type ApiAccess } from "./api.js";
import { randomUUID } from "node:crypto";
import { currentCode, normalizeSetup } from "./totp.js";
import { encodeCredential, isLogin, maxParts, readCredential } from "./credentials.js";
import { matchesKind, remotePlan, runRemote, type RemoteTask, type RemoteConsent } from "./remote.js";
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  nativeSecretBackendId, openSecretStore, SECRET_VALUE_MAX_CHARS, secretIndexPath,
  writePrivateJson, type SecretBackendOptions, type SecretStore,
} from "../core/secrets.js";

export interface VaultItem {
  id: string;
  alias: string;
  provider: ProviderId;
  updatedAt: string;
  grants: string[];
  details?: KeyDetails;
  /** The only address this key may be sent to. Set by the user, not an agent. */
  api?: ApiAccess;
}

export interface VaultEvent {
  at: string;
  action: string;
  id: string;
  caller: string;
  /** What was done. Never holds a credential, query, request body or reply. */
  detail?: string;
  /** Covered by a session allowance instead of its own review. */
  via?: "session";
}

interface StoredItem extends Omit<VaultItem, "grants"> {
  /** A new keystore account is staged for every rotation. Never exposed by the UI. */
  slot: string;
  parts?: number;
  /** Only rotating the key or changing this caller's grant invalidates its approvals. */
  grantedAt: Record<string, string>;
}
interface State {
  version: 1;
  items: StoredItem[];
  events: VaultEvent[];
  protection?: Policy;
  /** Crash recovery for a staged or superseded OS account. Never an active slot. */
  retired?: string;
  retiredParts?: number;
}

function part(slot: string, index: number) { return index ? slot + "." + index : slot; }
function validParts(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= maxParts;
}

const SERVICE = "agent-vault";
const MAX_EVENTS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REQUEST_EVENTS = new Set(["approved", "denied", "expired", "success", "failed"]);
const EVENTS = new Set([...REQUEST_EVENTS, "created", "rotated", "deleted", "granted", "shared-once", "revoked", "updated", "code-shown"]);
const MAX_DETAIL = 240;
const validDetail = (value: unknown) => value === undefined
  || (typeof value === "string" && value.length <= MAX_DETAIL && !/[\p{Cc}\p{Cf}]/u.test(value));
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

function isCaller(caller: string): boolean {
  return typeof caller === "string" && /^session-[0-9a-f]{16}$/.test(caller);
}

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function validAlias(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= 96
    && !/[\p{Cc}\p{Cf}]/u.test(value);
}
function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

// A permission change and a rotation can occur in the same millisecond. A
// previously approved action must not become valid again after a re-grant.
function nextRevision(previous: string): string {
  return new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
}

function validateValue(value: string, alias: string): void {
  if (typeof value !== "string" || !value.trim() || value.length > SECRET_VALUE_MAX_CHARS
      || /[\0\r\n]/.test(value) || normalize(alias) === normalize(value)
      || (value.trim().length >= 8 && normalize(alias).includes(normalize(value)))) {
    throw new VaultError("invalid-value");
  }
}

function itemOf(state: State, id: string): StoredItem {
  const item = state.items.find(row => row.id === id);
  if (!item) throw new VaultError("not-found");
  return item;
}

function revokeGrants(state: State, caller?: string) {
  let changed = false;
  for (const item of state.items) {
    for (const session of Object.keys(item.grantedAt)) {
      if (caller && session !== caller) continue;
      delete item.grantedAt[session];
      item.updatedAt = nextRevision(item.updatedAt);
      append(state, "revoked", item.id, session);
      changed = true;
    }
  }
  return changed;
}

function publicItem({ id, alias, provider, updatedAt, grantedAt, details, api }: StoredItem, caller?: string): VaultItem {
  return {
    id, alias, provider,
    ...(!caller && details ? { details } : {}),
    ...(api ? { api } : {}),
    updatedAt: caller ? grantedAt[caller] ?? updatedAt : updatedAt,
    grants: caller ? [caller] : Object.keys(grantedAt),
  };
}

function append(state: State, action: string, id: string, caller = "local", detail?: string, via?: "session"): void {
  if (!EVENTS.has(action) || !(caller === "local" || isCaller(caller)) || !(isId(id) || id === "")) {
    throw new VaultError("invalid-event");
  }
  const text = detail?.replace(/[\p{Cc}\p{Cf}]/gu, "");
  state.events.unshift({ at: new Date().toISOString(), action, id, caller,
    ...(text ? { detail: text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL - 1) + "…" : text } : {}), ...(via ? { via } : {}) });
  if (state.events.length > MAX_EVENTS) state.events.length = MAX_EVENTS;
}

function isMissing(err: unknown) {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** Refuse redirected files and directories even when the link is dangling. */
function checkPath(path: string, directory: boolean): boolean {
  try {
    const info = lstatSync(path);
    if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) throw new VaultError("invalid-storage");
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw new VaultError("invalid-storage");
  }
}

function readState(path: string): State {
  if (!checkPath(path, false)) return { version: 1, items: [], events: [] };
  try {
    const data: State = JSON.parse(readFileSync(path, "utf8"));
    const valid = data.version === 1 && Array.isArray(data.items) && Array.isArray(data.events)
      && (data.protection === undefined || (isId(data.protection.epoch) && validInterval(data.protection.minutes)))
      && data.items.every(row => isId(row.id) && isId(row.slot)
        && (row.details === undefined || validDetails(row.details))
        && (row.api === undefined || (row.provider === "generic" && row.parts === undefined && validApi(row.api)))
        && (isLogin(row.details?.kind) ? row.provider === "generic" && validParts(row.parts) : row.parts === undefined)
        && validAlias(row.alias) && isProvider(row.provider) && isTimestamp(row.updatedAt)
        && row.grantedAt && typeof row.grantedAt === "object" && !Array.isArray(row.grantedAt)
        && Object.entries(row.grantedAt).every(([caller, at]) => isCaller(caller) && isTimestamp(at)))
      && (data.retired === undefined || (isId(data.retired) && !data.items.some(row => row.slot === data.retired)))
      && (data.retiredParts === undefined || (!!data.retired && validParts(data.retiredParts)))
      && data.events.every(event => EVENTS.has(event.action) && (event.caller === "local" || isCaller(event.caller))
        && (isId(event.id) || event.id === "") && isTimestamp(event.at) && validDetail(event.detail)
        && (event.via === undefined || event.via === "session"));
    if (valid) return data;
  } catch { /* Corruption or read errors must not expose the file contents. */ }
  throw new VaultError("invalid-storage");
}

/**
 * The CLI and each MCP host can run concurrently. Refresh metadata under an
 * exclusive directory lock, fail busy rather than losing an update, and reclaim
 * a dead writer's marker only when the recorded process no longer exists.
 */
function lock(dir: string): () => void {
  const token = process.pid + "-" + randomUUID();
  const marker = join(dir, token);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new VaultError("invalid-storage");
    checkPath(dir, true);
    const files = readdirSync(dir);
    const owner = files[0];
    if (files.length !== 1 || !owner || !/^\d+-[a-f0-9-]+$/.test(owner)) throw new VaultError("busy");
    try {
      process.kill(Number(owner.split("-")[0]), 0);
      throw new VaultError("busy");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw new VaultError("busy");
    }
    try {
      unlinkSync(join(dir, owner));
      rmdirSync(dir);
      mkdirSync(dir, { mode: 0o700 });
    } catch { throw new VaultError("busy"); }
  }
  try {
    writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  } catch {
    rmdirSync(dir);
    throw new VaultError("invalid-storage");
  }
  return () => {
    unlinkSync(marker);
    rmdirSync(dir);
  };
}

type Options = Pick<SecretBackendOptions, "platform" | "exec" | "keychainPath"> & { verify?: DeviceCheck };

export class VaultStore {
  private display?: {
    token: string; id: string; revision: string; scope: AbortSignal; until: number; caller?: string;
  };
  readonly protection: VaultProtection;
  private readonly dir: string;
  private readonly path: string;
  private readonly native: SecretStore | null;

  constructor(dataRoot: string, options: Options = {}) {
    this.dir = join(dataRoot, "vault");
    this.path = join(this.dir, "index.json");
    this.protection = new VaultProtection(options.platform ?? process.platform,
      () => this.read().protection ?? initialPolicy, options.verify);
    const backend = nativeSecretBackendId(options.platform);
    this.native = backend && backend !== "file"
      ? openSecretStore({ ...options, connectorId: SERVICE, dataRoot: this.dir, backend })
      : null;
  }

  status(): { backend: string; available: boolean } {
    const backend = this.native?.backend ?? "unsupported";
    try {
      return { backend, available: this.native?.availability().ok ?? false };
    } catch {
      return { backend, available: false };
    }
  }

  private read(): State {
    checkPath(this.dir, true);
    return readState(this.path);
  }

  private state(): State {
    const state = this.read();
    this.protection.requireOpen(state.protection ?? initialPolicy);
    return state;
  }

  /** Persist revocation, never authentication. Even an in-flight prompt
   * started in another process must not reopen a manually locked Vault. */
  lockAll(minutes?: unknown) {
    if (minutes !== undefined && !validInterval(minutes)) throw new VaultError("invalid-input");
    if (!this.protection.status().method) throw new VaultError("verification-unavailable");
    try {
      this.exclusiveRaw(state => {
        const previous = state.protection ?? initialPolicy;
        if (minutes !== undefined) this.protection.requireOpen(previous);
        state.protection = { epoch: randomUUID(), minutes: minutes ?? previous.minutes };
        revokeGrants(state);
        writePrivateJson(this.path, state);
      });
    } finally { this.protection.invalidate(); }
  }

  /** Session cleanup is allowed even after expiry. It cannot read or grant access. */
  endSession(caller: string) {
    if (!isCaller(caller)) throw new VaultError("invalid-caller");
    this.exclusiveRaw(state => {
      if (revokeGrants(state, caller)) writePrivateJson(this.path, state);
    });
  }

  /** The SDK honors a recorded backend on reads. Never accept a file override. */
  private keystore(): SecretStore {
    if (!this.native) throw new VaultError("backend-unavailable");
    const path = secretIndexPath(this.dir, SERVICE);
    checkPath(join(this.dir, "secrets"), true);
    if (checkPath(path, false)) {
      try {
        const index = JSON.parse(readFileSync(path, "utf8"));
        if (index.connectorId !== SERVICE || index.version !== 1 ||
            !Object.values(index.entries).every(row => (row as { backend: string }).backend === this.native!.backend)) {
          throw new VaultError("invalid-storage");
        }
      } catch { throw new VaultError("invalid-storage"); }
    }
    return this.native;
  }

  private exclusiveRaw<T>(use: (state: State) => T): T {
    try {
      checkPath(this.dir, true);
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const release = lock(join(this.dir, "write.lock"));
      try {
        return use(this.read());
      } finally { release(); }
    } catch (err) {
      if (err instanceof VaultError) throw err;
      // No backend-specific stderr or OS details cross the Vault boundary.
      throw new VaultError("store-failed");
    }
  }

  private exclusive<T>(use: (state: State) => T): T {
    return this.exclusiveRaw(state => {
      this.protection.requireOpen(state.protection ?? initialPolicy);
      return use(state);
    });
  }

  private update<T>(change: (state: State) => T): T {
    return this.exclusive(state => {
      const result = change(state);
      writePrivateJson(this.path, state);
      return result;
    });
  }

  list(): VaultItem[] {
    return this.state().items.map(item => publicItem(item));
  }

  search(caller: string, query: string, usableOnly = false): VaultItem[] {
    if (!isCaller(caller) || typeof query !== "string" || query.length > 128) throw new VaultError("invalid-query");
    const term = normalize(query);
    return this.state().items.filter(item => (!usableOnly || !expired(item.details)) && Object.hasOwn(item.grantedAt, caller)
      && (normalize(item.alias).includes(term) || item.provider.includes(term)))
      .map(item => publicItem(item, caller));
  }

  create(alias: string, provider: VaultItem["provider"], value: unknown, details?: unknown, api?: unknown): VaultItem {
    if (!validAlias(alias) || !isProvider(provider)) throw new VaultError("invalid-item");
    if (typeof value === "string") validateValue(value, alias);
    return this.save({ id: randomUUID(), alias: alias.trim().normalize("NFC"), provider,
      ...(api === undefined || api === null ? {} : { api: parseApi(api) }) }, value, details);
  }

  /** Omitting api keeps the approved address. Null removes it. */
  updateDetails(id: string, details: unknown, revision: unknown, api?: unknown): void {
    if (!validDetails(details)) throw new VaultError("invalid-details");
    const next = api === undefined || api === null ? undefined : parseApi(api);
    this.update(state => {
      const item = itemOf(state, id);
      if (item.provider === "totp" || ((isLogin(details.kind) || item.parts) && item.details?.kind !== details.kind)) {
        throw new VaultError("invalid-details");
      }
      if (item.updatedAt !== revision) throw new VaultError("access-changed");
      const before = JSON.stringify(item.api);
      if (next) {
        if (item.provider !== "generic" || item.parts) throw new VaultError("invalid-api");
        const secret = this.readValue(item, state);
        for (const label of Object.values(next)) validateValue(secret, label);
        item.api = next;
      } else if (api === null) delete item.api;
      item.details = details;
      item.updatedAt = nextRevision(item.updatedAt);
      for (const caller of Object.keys(item.grantedAt)) item.grantedAt[caller] = item.updatedAt;
      append(state, "updated", id, undefined, JSON.stringify(item.api) === before ? undefined
        : item.api ? "API address · " + apiHost(item.api) : "API address removed");
    });
  }

  rotate(id: string, value: unknown, details?: unknown, revision?: unknown): VaultItem {
    if (!isId(id)) throw new VaultError("not-found");
    return this.save(id, value, details, revision);
  }

  // The OS store and our JSON index cannot commit atomically. Retry after an
  // interruption only on the next key mutation, never on metadata-only reads.
  private recover(state: State, native: SecretStore): void {
    if (!state.retired) return;
    for (let i = 0; i < (state.retiredParts ?? 1); i++) native.delete(part(state.retired, i));
    delete state.retired;
    delete state.retiredParts;
    writePrivateJson(this.path, state);
  }

  /** Stage a fresh account so failed saves leave an existing key intact. */
  private save(target: string | Pick<VaultItem, "id" | "alias" | "provider" | "api">, value: unknown, details?: unknown, revision?: unknown): VaultItem {
    return this.exclusive(state => {
      const item: StoredItem = typeof target === "string"
        ? itemOf(state, target)
        : { ...target, grantedAt: {}, slot: "", updatedAt: "" };
      if (item.parts && revision !== item.updatedAt) throw new VaultError("access-changed");
      if (details !== undefined) {
        if (!validDetails(details) || item.provider === "totp" ||
            (item.slot && (item.parts || isLogin(details.kind)) && item.details?.kind !== details.kind)) throw new VaultError("invalid-details");
        item.details = details;
      }
      let chunks: string[];
      const structured = item.details && isLogin(item.details.kind);
      if (item.api && (structured || item.provider !== "generic")) throw new VaultError("invalid-api");
      if (structured && item.details) {
        if (item.provider !== "generic") throw new VaultError("invalid-credential");
        chunks = encodeCredential(item.details, value, item.alias);
      } else {
        if (typeof value !== "string") throw new VaultError("invalid-value");
        if (item.provider === "totp" && !this.protection.status().method) throw new VaultError("verification-unavailable");
        const secret = item.provider === "totp" ? normalizeSetup(value, item.alias) : value;
        validateValue(secret, item.alias);
        if (item.details) for (const label of [...item.details.tags, ...item.details.scopes]) validateValue(secret, label);
        if (item.api) for (const label of Object.values(item.api)) validateValue(secret, label);
        chunks = [secret];
      }
      if (!item.slot && state.items.some(row => normalize(row.alias) === normalize(item.alias))) {
        throw new VaultError("duplicate-alias");
      }
      const native = this.keystore();
      this.recover(state, native);
      const previous = item.slot;
      const previousParts = item.parts;
      const slot = randomUUID();
      writePrivateJson(this.path, { ...state, retired: slot, retiredParts: structured ? chunks.length : undefined });
      try {
        for (const [i, chunk] of chunks.entries()) {
          const name = part(slot, i);
          native.set(name, chunk);
          if (structured && native.get(name) !== chunk) throw new VaultError("store-failed");
        }
        this.protection.requireOpen(state.protection ?? initialPolicy);
        if (!previous) state.items.push(item);
        item.slot = slot;
        if (structured) item.parts = chunks.length;
        item.updatedAt = nextRevision(item.updatedAt);
        for (const caller of Object.keys(item.grantedAt)) item.grantedAt[caller] = item.updatedAt;
        append(state, previous ? "rotated" : "created", item.id, undefined,
          [item.provider === "generic" ? kindLabels[item.details?.kind ?? "api-key"] : providerLabel(item.provider),
            ...(item.api ? [apiHost(item.api)] : [])].join(" · "));
        if (previous) { state.retired = previous; state.retiredParts = previousParts; }
        writePrivateJson(this.path, state);
      } catch (err) {
        try { for (let i = 0; i < chunks.length; i++) native.delete(part(slot, i)); } catch { /* durable retry */ }
        throw err;
      }
      try { this.recover(state, native); } catch { /* durable retry on the next key mutation */ }
      return publicItem(item);
    });
  }

  delete(id: string): void {
    this.update(state => {
      const item = itemOf(state, id);
      const native = this.keystore();
      this.recover(state, native);
      if (item.parts) {
        state.retired = item.slot;
        state.retiredParts = item.parts;
      } else native.delete(item.slot);
      state.items = state.items.filter(row => row.id !== id);
      append(state, "deleted", id);
      if (item.parts) {
        writePrivateJson(this.path, state);
        this.recover(state, native);
      }
    });
  }

  grant(id: string, caller: string): VaultItem {
    return this.setGrant(id, caller, true);
  }

  /** Resolve only in the unlocked review window, never as an MCP lookup. */
  shareCandidate(alias: string) {
    const item = this.state().items.find(row => normalize(row.alias) === normalize(alias) && !expired(row.details));
    return item && publicItem(item);
  }

  reviewShare(alias: string, id: string, revision: string, caller: string, duration: "once" | "session") {
    if (!isCaller(caller)) throw new VaultError("invalid-caller");
    return this.update(state => {
      const item = itemOf(state, id);
      if (normalize(item.alias) !== normalize(alias) || item.updatedAt !== revision || expired(item.details)
          || Object.hasOwn(item.grantedAt, caller)) throw new VaultError("access-changed");
      if (duration === "session") {
        item.updatedAt = nextRevision(item.updatedAt);
        item.grantedAt[caller] = item.updatedAt;
      }
      append(state, duration === "session" ? "granted" : "shared-once", id, caller);
      return publicItem(item, caller);
    });
  }

  revoke(id: string, caller: string): VaultItem {
    return this.setGrant(id, caller, false);
  }

  private setGrant(id: string, caller: string, grant: boolean): VaultItem {
    if (!isCaller(caller)) throw new VaultError("invalid-caller");
    return this.update(state => {
      const item = itemOf(state, id);
      if (Object.hasOwn(item.grantedAt, caller) !== grant) {
        item.updatedAt = nextRevision(item.updatedAt);
        if (grant) item.grantedAt[caller] = item.updatedAt;
        else delete item.grantedAt[caller];
        append(state, grant ? "granted" : "revoked", id, caller);
      }
      return publicItem(item, grant ? caller : undefined);
    });
  }

  activity(): VaultEvent[] {
    return this.state().events.map(({ at, action, id, caller, detail, via }) => ({ at, action, id, caller,
      ...(detail ? { detail } : {}), ...(via ? { via } : {}) }));
  }

  clearActivity(): void {
    this.update(state => { state.events = []; });
  }

  record(action: string, id: string, caller: string, detail?: string, via?: "session"): void {
    if (!isCaller(caller) || !(REQUEST_EVENTS.has(action) || (action === "revoked" && via))) {
      throw new VaultError("invalid-event");
    }
    this.update(state => append(state, action, id, caller, detail, via));
  }

  private readValue(item: StoredItem, state: State) {
    let value: string | null;
    try { value = this.keystore().get(item.slot); }
    catch { throw new VaultError("backend-unavailable"); }
    if (!value) throw new VaultError("not-found");
    this.protection.requireOpen(state.protection ?? initialPolicy);
    return value;
  }

  private profile(id: string, revision: unknown, action?: { caller: string; once: boolean; task: RemoteTask }) {
    return this.exclusive(state => {
      const item = itemOf(state, id);
      const version = action && !action.once ? item.grantedAt[action.caller] : item.updatedAt;
      if (!item.parts || !item.details || !version || version !== revision) throw new VaultError("access-changed");
      if (action && (!isCaller(action.caller) || expired(item.details) || !matchesKind(action.task, item.details.kind))) {
        throw new VaultError("not-available");
      }
      const native = this.keystore();
      let encoded = "";
      for (let i = 0; i < item.parts; i++) {
        const chunk = native.get(part(item.slot, i));
        if (!chunk) throw new VaultError("not-found");
        encoded += chunk;
      }
      this.protection.requireOpen(state.protection ?? initialPolicy);
      return readCredential(item.details, encoded, item.alias);
    });
  }

  // Private local editor only. Never return the full record, even to the UI.
  connection(id: string, revision: unknown) {
    return this.profile(id, revision).connection;
  }

  planRemote(id: string, revision: string, action: { caller: string; once: boolean; task: RemoteTask }) {
    return remotePlan(action.task, this.profile(id, revision, action).connection);
  }

  executeRemote(id: string, revision: string, action: { caller: string; once: boolean; task: RemoteTask },
    consent: RemoteConsent, signal: AbortSignal) {
    return runRemote(action.task, this.profile(id, revision, action), consent, signal);
  }

  // A short-lived display is local to one UI process. No seed or code is
  // cached here, persisted in the index, or exposed as an MCP tool result.
  async showCode(id: string, revision: string, signal: AbortSignal, unlockToken?: string, request?: {
    caller: string; check: () => void; once?: boolean;
  }) {
    const item = itemOf(this.state(), id);
    if (item.provider !== "totp" || item.updatedAt !== revision) throw new VaultError("access-changed");
    request?.check();
    const scope = await this.protection.confirm(signal, item.alias, unlockToken);
    if (scope.aborted || signal.aborted) throw new VaultError("verification-cancelled");
    request?.check();
    const display = {
      token: randomUUID(), id, revision, scope, caller: request?.once ? undefined : request?.caller,
      until: Math.min(Date.now() + 90_000, this.protection.status().expiresAt ?? 0),
    };
    this.display = display;
    try {
      const code = this.refreshCode(display.token);
      request?.check();
      this.update(state => append(state, "code-shown", id, request?.caller));
      return code;
    } catch (err) {
      this.display = undefined;
      throw err;
    }
  }

  refreshCode(token: string) {
    const view = this.display;
    if (!view || view.token !== token || view.scope.aborted || Date.now() >= view.until) {
      throw new VaultError("display-expired");
    }
    return this.exclusive(state => {
      const item = itemOf(state, view.id);
      if (item.provider !== "totp" || item.updatedAt !== view.revision ||
          (view.caller && !Object.hasOwn(item.grantedAt, view.caller))) throw new VaultError("access-changed");
      const code = currentCode(this.readValue(item, state));
      if (Date.now() >= view.until || view.scope.aborted) throw new VaultError("display-expired");
      return { ...code, token, until: view.until };
    });
  }

  hideCode(token: string) {
    if (this.display?.token === token) this.display = undefined;
  }

  /** Internal to an approved provider action. Never return credentials over MCP. */
  withSecret<T>(id: string, fn: (value: string, api?: ApiAccess) => T, approval?: {
    caller: string; updatedAt: string; provider?: ProviderId; once?: boolean;
  }): T {
    return this.exclusive(state => {
      const item = itemOf(state, id);
      if (item.provider === "totp" || item.parts) throw new VaultError("not-available");
      if (expired(item.details)) throw new VaultError("key-expired");
      if (approval && (!(operationFor(item.provider) || item.api) || !isCaller(approval.caller)
        || (approval.provider !== undefined && approval.provider !== item.provider)
        || (approval.once ? item.updatedAt : item.grantedAt[approval.caller]) !== approval.updatedAt)) {
        throw new VaultError("access-changed");
      }
      return fn(this.readValue(item, state), item.api);
    });
  }
}
