import { mcpInteractions } from "../sdk/interactions.js";
import { requestPrivateInput } from "../sdk/input-channel.js";
import { validPrivateInput } from "../sdk/private-input.js";
import { apiRequest, describeCall, describeScope, runApi, sendsKeyAs, type ApiCall } from "./api.js";
import { randomBytes, randomUUID } from "node:crypto";
import { McpError, type McpTool } from "../sdk/stdio.js";
import { isProvider, operationFor, providerIds, providerLabel, runSearch } from "./providers.js";
import { VaultError, type VaultStore, type VaultItem } from "./store.js";
import { prefillSchema, validatePrefill } from "./credentials.js";
import { matchesProgram, programName, type Program } from "./programs.js";
import { describeCommand, runPrefix } from "./run.js";

type Body = Record<string, unknown>;
type State = "pending" | "saved" | "approved" | "denied" | "expired" | "used" | "failed" | "shown";
interface Request {
  id: string;
  caller: string;
  kind: "save" | "access" | "authentication" | "run" | "program";
  alias: string;
  provider: VaultItem["provider"];
  itemId?: string;
  query?: string;
  updatedAt?: string;
  expiresAt: number;
  state: State;
  terminal?: boolean;
  prefill?: Body;
  /** A command waiting for its first use of this key. */
  run?: Program & { command: string };
  /** A program the agent asks the user to add to the key. */
  program?: string;
  http?: ApiCall;
  /** Runs under a session allowance. Rechecked until the reply arrives. */
  via?: "session";
}

/** This session may run programs with a key. Lives in memory only. */
interface Grant {
  id: string;
  revision: string;
  until: "lock" | "session";
  programs?: string[];
  /** Files the user saw or chose by name. Null accepts the first one found. */
  paths: Map<string, string | null>;
}
export interface RunRequest extends Program { aliases: string[]; command: string }
export type RunReply = { secrets: string[] } | { error: string };
const key = (alias: string) => alias.normalize("NFKC").trim().toLowerCase();
const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function field(value: unknown, max = 96): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new VaultError("invalid-input");
  }
  return value.trim();
}

function schema(properties: Body, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}
const str = { type: "string" };

/** Written to the local activity log. No aliases, queries, bodies or replies. */
function describe(req: Request) {
  if (req.http) return describeCall(req.http);
  if (req.run) return describeCommand(req.run.command);
  if (req.program) return "Allow program " + req.program;
  if (req.kind === "save") return "Save credential";
  if (req.kind === "authentication") return "Show verification code";
  const operation = operationFor(req.provider);
  return operation && operation.label + " · " + operation.destination;
}

/** Failures with a next step. Activity shows the reason, the agent gets both. */
const explained: Record<string, { reason: string; message: string }> = {
  "tls-verification-required": { reason: "tls verification required",
    message: "Vault requires TLS verification. Restore certificate checks in the host and request approval again." },
};

/** Every MCP process gets an independent approval inbox. No client-supplied identity. */
export class VaultRequests {
  readonly caller = "session-" + randomBytes(8).toString("hex");
  private readonly stop = new AbortController();
  private scope?: AbortSignal;
  private readonly entries = new Map<string, Request>();
  /** Keys this session may read with, by item id. The value is the item
   * revision, so replacing the key or changing its details or address ends the
   * allowance. It lives in memory only and a lock clears it. */
  private readonly readable = new Map<string, string>();
  /** Keys this session may run programs with, by normalized alias. */
  private readonly grants = new Map<string, Grant>();
  /** Outcomes kept after a lock clears the requests. No details, only states. */
  private readonly ended = new Map<string, State | "locked">();

  constructor(
    readonly store: VaultStore,
    private readonly launch: (page: "approvals" | "keys") => Promise<void>,
    private readonly send?: typeof fetch,
    private readonly now = Date.now,
  ) {}

  private withdraw() {
    for (const [id, { state }] of this.entries) {
      this.ended.set(id, state === "pending" || state === "approved" ? "locked" : state);
    }
    this.entries.clear();
    this.readable.clear();
    this.trimEnded();
  }

  private trimEnded() {
    for (const id of this.ended.keys()) {
      if (this.ended.size <= 100) break;
      this.ended.delete(id);
    }
  }

  private mayRead(item: VaultItem) {
    return !!item.api && this.readable.get(item.id) === item.updatedAt;
  }

  /** Items with an active session allowance for GET. */
  reads() {
    this.expire();
    if (!this.readable.size) return [];
    return this.store.usable().filter(item => this.mayRead(item)).map(item => item.id);
  }

  /** How long this session may use each key, by item id. */
  opened() {
    this.expire();
    return Object.fromEntries([...this.grants.values()].filter(grant => this.holds(grant)).map(({ id, until }) => [id, until]));
  }

  private holds(grant: Grant) {
    return this.store.granted(grant.id, this.caller, grant.revision);
  }

  /** A lock ends every grant except those the user gave for the session. */
  private endGrants(all = false) {
    for (const [alias, grant] of this.grants) {
      if (all || grant.until === "lock" || !this.holds(grant)) this.grants.delete(alias);
    }
    this.store.endSession(this.caller, [...this.grants.values()].map(grant => grant.id));
  }

  /** Someone else may have used this window. Nothing it allowed can stay. */
  revokeAll() {
    this.store.protection.invalidate();
    this.endGrants(true);
  }

  private allow(item: VaultItem, until: Grant["until"], paths: Grant["paths"]) {
    const revision = this.store.grant(item.id, this.caller, until === "session" ? "Until the session ends" : "Until Vault locks");
    this.grants.set(key(item.alias), { id: item.id, revision, until, programs: item.programs, paths });
  }

  stopReads(id: string) {
    this.expire();
    const item = this.store.usable().find(row => row.id === id);
    if (!item || !this.mayRead(item)) throw new VaultError("access-changed");
    this.readable.delete(id);
    this.store.record("revoked", id, this.caller, describeScope(item.api!), "session");
  }

  /** The same deadline as the local window, also as a duration for the model. */
  private timing(req: Request) {
    if (req.state !== "pending" && req.state !== "approved") return {};
    const { locked, expiresAt: locksAt } = this.store.protection.status();
    const left = (time: number) => Math.max(0, Math.floor((time - this.now()) / 1000));
    return {
      ...(req.state === "pending" ? { waitingFor: req.terminal ? "private-input" : locked ? "unlock" : "review" } : {}),
      expiresAt: req.expiresAt, expiresInSeconds: left(req.expiresAt),
      // The automatic lock withdraws requests too.
      ...(locksAt && locksAt < req.expiresAt ? { locksInSeconds: left(locksAt) } : {}),
    };
  }

  private expire() {
    const scope = this.store.protection.scope();
    if (this.scope !== scope) {
      if (this.scope) this.endGrants();
      this.withdraw();
      this.scope = scope;
      scope.addEventListener("abort", () => {
        this.withdraw();
        try { this.endGrants(); } catch { /* retry before serving the next scope */ }
      }, { once: true });
    }
    const time = this.now();
    for (const [id, req] of this.entries) {
      if (req.expiresAt > time) continue;
      if (req.state === "pending" || req.state === "approved") {
        req.state = "expired";
        delete req.prefill;
        if (!this.store.protection.status().locked) this.store.record("expired", req.itemId ?? "", this.caller, describe(req));
      }
      if (time - req.expiresAt > 300_000) this.entries.delete(id);
    }
  }

  /** Shown while locked. Says that something waits and until when, nothing else. */
  waiting() {
    this.expire();
    const times = [...this.entries.values()].filter(r => r.state === "pending" && !r.terminal).map(r => r.expiresAt);
    return times.length ? { count: times.length, expiresAt: Math.min(...times) } : undefined;
  }

  pending() {
    this.expire();
    return Array.from(this.entries.values()).filter(r => r.state === "pending" && !r.terminal)
      .map(r => {
        if (r.run || r.program) {
          const item = this.store.find(r.alias);
          const program = r.run?.program;
          return { ...r, run: r.run && { ...r.run }, itemId: item?.id, updatedAt: item?.updatedAt, operation: undefined,
            available: !!item && item.provider !== "totp" && (!program || matchesProgram(item.programs, program)) };
        }
        const item = r.kind === "save" ? undefined : this.current(r);
        return { ...r, http: r.http && structuredClone(r.http),
          sendsKeyAs: r.http && item?.api ? sendsKeyAs(item.api) : undefined,
          sessionScope: this.sessionAllowed(r) ? item?.api?.url : undefined, available: r.kind === "save" || !!item,
          operation: r.kind === "access" ? operationFor(r.provider) : undefined };
      });
  }

  /** Only reading. Each request that can change data gets its own review. */
  private sessionAllowed(req: Request) {
    return req.http?.method === "GET";
  }

  private current(req: Request) {
    return this.store.usable().find(item => item.id === req.itemId && item.updatedAt === req.updatedAt && item.provider === req.provider);
  }

  private status(id: unknown) {
    this.expire();
    const key = field(id);
    const ended = this.ended.get(key);
    if (ended) return { state: ended };
    const req = this.entries.get(key);
    if (!req) throw new McpError("Request not found. It ended a while ago or belongs to another session. Start a new request if you still need it.");
    return { state: req.state, ...this.timing(req) };
  }

  private followUp(id: unknown, kind: "access" | "authentication", work: { query?: string; http?: Body } = {}) {
    this.expire();
    const item = this.store.usable().find(v => v.id === id);
    if (!item || (kind === "access" ? !work.http && !operationFor(item.provider) :
      item.provider !== "totp" || !this.store.protection.status().method)) throw new VaultError("not-available");
    if (work.http && !item.api) {
      throw new McpError("This credential has no approved API address. Ask the user to set one in Vault under Manage → Edit details.");
    }
    const http = work.http && apiRequest(item.api!, work.http);
    const via = http?.method === "GET" && this.mayRead(item) ? "session" as const : undefined;
    return this.request({ kind, alias: item.alias, provider: item.provider, query: work.query, http, via, itemId: item.id,
      updatedAt: item.updatedAt });
  }

  /**
   * agent-vault run asks here for the keys of one command. Vault checks who may
   * use them, never what the command does. The first use of a key waits for the
   * user. Leaving early keeps the request open, so the next try finds the answer.
   */
  async run({ aliases, command, ...program }: RunRequest, gone: AbortSignal): Promise<RunReply> {
    try {
      const grants: Grant[] = [];
      for (const alias of aliases) {
        const grant = await this.permit(alias, { ...program, command }, gone);
        if ("error" in grant) return grant;
        grants.push(grant);
      }
      const secrets: string[] = [];
      for (const grant of grants) {
        // Another process can hold the index for a moment.
        for (let tries = 0; ; tries++) {
          try {
            this.expire();
            if (gone.aborted || (grant.until === "lock" && this.store.protection.status().locked)) throw new VaultError("access-changed");
            secrets.push(this.store.release(grant.id, this.caller, grant.revision, describeCommand(command)));
            break;
          } catch (error) {
            if (!(error instanceof VaultError && error.code === "busy") || tries >= 20) throw error;
            await later(50);
          }
        }
      }
      return { secrets };
    } catch (error) {
      if (error instanceof McpError) return { error: error.message };
      const code = error instanceof VaultError ? error.code : "";
      return { error: code === "access-changed" ? "Access changed while this command was starting. Run it again."
        : code === "backend-unavailable" ? "The system key store is unavailable. Ask the user to unlock it."
        : "Vault could not provide the credential. Ask the user to check the local Vault." };
    }
  }

  private async permit(alias: string, run: Program & { command: string }, gone: AbortSignal): Promise<Grant | { error: string }> {
    const same = (req: Request) => req.kind === "run" && req.state === "pending" && key(req.alias) === key(alias)
      && req.run!.program === run.program && req.run!.path === run.path;
    while (true) {
      this.expire();
      const { locked } = this.store.protection.status();
      const grant = this.grants.get(key(alias));
      if (grant && !(locked && grant.until === "lock") && this.holds(grant) && this.accepts(grant, run)) return grant;
      if (!locked) {
        const item = this.store.find(alias);
        const error = !item || item.provider === "totp"
          ? "No credential named " + alias + " can be used here. Look with vault_search, or ask the user to add it with vault_request_save."
          : matchesProgram(item.programs, run.program) ? undefined
          : item.alias + " can only be used with " + item.programs!.join(", ") + ".\nTo ask the user to add " + run.program + ", call vault_request_program.";
        if (error) {
          for (const req of this.entries.values()) if (same(req)) req.state = "failed";
          this.store.record("failed", item?.id ?? "", this.caller, describeCommand(run.command) + (item?.programs ? " · only for " + item.programs.join(", ") : " · not found"));
          return { error };
        }
      }
      let req = [...this.entries.values()].find(same);
      if (!req) {
        const { requestId } = await this.request({ kind: "run", alias, provider: "generic", run });
        req = this.entries.get(requestId);
      }
      // A lock removes the entry. An unlock means the checks above can run.
      while (req && this.entries.get(req.id) === req && req.state === "pending" && this.store.protection.status().locked === locked) {
        if (gone.aborted) return { error: "Stopped." };
        await later(200);
        this.expire();
      }
      const state = req && (this.ended.get(req.id) ?? req.state);
      if (state === "pending" || state === "approved") continue;
      return { error: state === "denied" ? "The user denied this. Do not repeat it unless they ask."
        : state === "expired" ? "Nobody answered in time. Ask the user before trying again."
        : "Vault locked before the user answered. Ask the user before trying again." };
    }
  }

  /** A restricted key follows the file the user saw. Another file with the same name asks again. */
  private accepts(grant: Grant, { program, path }: Program) {
    if (!grant.programs) return true;
    if (!matchesProgram(grant.programs, program)) return false;
    const known = grant.paths.get(program.toLowerCase());
    if (known === null) grant.paths.set(program.toLowerCase(), path);
    return known === null || known === path;
  }

  /** The user lets this session run programs with one key. */
  open(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "run" || (body.scope !== undefined && body.scope !== "session")) throw new VaultError("invalid-request");
    const item = this.store.find(req.alias);
    if (!item || item.updatedAt !== body.revision || !matchesProgram(item.programs, req.run!.program)) throw new VaultError("access-changed");
    const before = this.grants.get(key(item.alias));
    const paths = new Map(before && this.holds(before) ? before.paths : []).set(req.run!.program.toLowerCase(), req.run!.path);
    this.allow(item, body.scope === "session" ? "session" : "lock", paths);
    req.state = "approved";
  }

  private requestProgram(alias: string, program: string) {
    this.expire();
    if (!this.store.protection.status().locked) {
      const item = this.store.find(alias);
      if (!item || item.provider === "totp") throw new McpError("No credential has this alias. Look with vault_search.");
      if (matchesProgram(item.programs, program)) return { state: "allowed", alias: item.alias, onlyFor: item.programs ?? "any program" };
    }
    return this.request({ kind: "program", alias, provider: "generic", program });
  }

  /** The user edited the list. The requested program may be left out. */
  setPrograms(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "program") throw new VaultError("invalid-request");
    const before = this.grants.get(key(req.alias));
    const held = before && this.holds(before) ? before : undefined;
    const id = this.store.find(req.alias)?.id;
    if (!id) throw new VaultError("access-changed");
    const item = this.store.updatePrograms(id, body.revision, body.programs);
    if (matchesProgram(item.programs, req.program!)) {
      this.allow(item, held?.until ?? "lock", new Map(held?.paths).set(req.program!.toLowerCase(), null));
    }
    req.state = "saved";
  }

  private get(id: unknown, state?: State) {
    this.expire();
    const req = this.entries.get(field(id));
    if (!req || (state && (state !== req.state || req.terminal))) throw new VaultError("invalid-request");
    return req;
  }

  private async request(details: Pick<Request, "kind" | "alias" | "provider" | "itemId" | "query" | "updatedAt" | "prefill" | "http" | "via" | "run" | "program">,
    expiresAt = this.now() + 300_000) {
    this.expire();
    if ([...this.entries.values()].filter(r => r.state === "pending").length >= 5 || this.entries.size >= 100) throw new McpError("Request limit reached.");
    const req: Request = { ...details, caller: this.caller, id: randomUUID(), expiresAt, state: "pending" };
    this.entries.set(req.id, req);
    if (req.via) {
      req.state = "approved";
      return { requestId: req.id, state: req.state, allowedBy: req.via, ...this.timing(req) };
    }
    const scope = this.scope!;
    if (req.kind === "save" && !req.prefill && validPrivateInput(req)) {
      req.terminal = true;
      // Leave slow prompts active without blocking the serialized MCP transport.
      const completion = requestPrivateInput("agent-vault", req, AbortSignal.any([scope, this.stop.signal])).then(result => {
        if (req.state === "pending" && result !== "unavailable") {
          req.state = result === "saved" ? "saved" : result === "cancelled" ? "denied" : "failed";
        }
        return result;
      });
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([completion, new Promise<"pending">(resolve => {
        timer = setTimeout(() => resolve("pending"), 8000);
      })]);
      clearTimeout(timer);
      if (scope.aborted) throw new McpError("Vault locked. Start a new request.");
      if (outcome !== "unavailable") {
        if (outcome === "pending") void completion.then(result => {
          if (result === "unavailable") req.state = "failed";
        });
        return { requestId: req.id, state: req.state, outcome, channel: "terminal", ...this.timing(req) };
      }
      delete req.terminal;
    }
    try { await this.launch("approvals"); }
    catch {
      this.entries.delete(req.id);
      throw new McpError(req.kind === "save" && !req.prefill ? "Local Vault UI unavailable. Start vault tui in an interactive terminal and retry with a simple public alias."
        : "Open this session on a desktop with a local Vault window to review the request.");
    }
    return { requestId: req.id, state: req.state, ...this.timing(req) };
  }

  private shared(approval: Request) {
    const item = this.current(approval);
    if (approval.via && (!item || !this.mayRead(item))) throw new VaultError("access-changed");
    if (!item || !(approval.http ? item.api : operationFor(item.provider))) {
      throw new VaultError("not-available");
    }
    return item;
  }

  save(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "save" || body.provider !== req.provider) throw new VaultError("invalid-request");
    const item = this.store.create(field(body.alias), req.provider, body.value, body.details, body.api, body.programs);
    // Entering a key for this session also lets it use the key until the lock.
    if (this.store.find(item.alias)) this.allow(item, "lock", new Map(item.programs?.map(program => [program.toLowerCase(), null])));
    req.state = "saved";
    delete req.prefill;
  }

  decide(id: unknown, allow: boolean, body: Body = {}) {
    const req = this.get(id, "pending");
    const session = body.scope === "session";
    if (allow) {
      if (req.kind !== "access" || (body.scope !== undefined && !(session && this.sessionAllowed(req)))) {
        throw new VaultError("invalid-request");
      }
      const item = this.shared(req);
      if (session) {
        this.store.record("approved", item.id, this.caller, describeScope(item.api!), "session");
        this.readable.set(item.id, item.updatedAt);
        req.state = "approved";
        return;
      }
    }
    const state = allow ? "approved" : "denied";
    this.store.record(state, req.itemId ?? "", this.caller, describe(req));
    req.state = state;
    delete req.prefill;
  }

  // Only the local HTTP handler calls this. Recheck the requesting session
  // after the OS prompt, including expiry, revocation and replacement.
  async showAuthentication(id: unknown, signal: AbortSignal, unlockToken?: string) {
    const req = this.get(id, "pending");
    if (req.kind !== "authentication" || !req.itemId) throw new VaultError("invalid-request");
    const check = () => {
      if (this.get(id, "pending") !== req || !this.current(req)) {
        throw new VaultError("access-changed");
      }
    };
    const item = this.store.list().find(item => item.id === req.itemId);
    if (!item) throw new VaultError("not-available");
    const view = await this.store.showCode(item.id, item.updatedAt, signal, unlockToken,
      { caller: this.caller, check });
    req.state = "shown";
    return view;
  }

  /** Other Vault processes can lock, replace or revoke during network I/O. */
  private watch(req: Request, controller: AbortController) {
    const timer = setInterval(() => {
      try { this.shared(req); } catch { controller.abort(); }
    }, 250);
    return () => clearInterval(timer);
  }

  private async runAction(id: unknown, cancelled?: AbortSignal) {
    const req = this.get(id, "approved");
    if (req.kind !== "access" || !(req.query || req.http) || !req.itemId || !req.updatedAt) {
      throw new VaultError("invalid-request");
    }
    req.state = "used"; // consume before async I/O, even when the provider fails
    let running: AbortSignal | undefined;
    try {
      const item = this.shared(req);
      const signals = [this.store.protection.requireOpen(), this.stop.signal];
      if (cancelled) signals.push(cancelled);
      const controller = new AbortController();
      signals.push(controller.signal, AbortSignal.timeout(Math.max(1, Math.min(req.expiresAt - this.now(), req.http ? 45_000 : 15_000))));
      const signal = running = AbortSignal.any(signals);
      signal.throwIfAborted();
      // A host can inherit development-only Node settings. Never send a
      // credential through the default transport with TLS verification off.
      if (!this.send && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
        throw new VaultError("tls-verification-required");
      }
      const provenance = { caller: this.caller, updatedAt: req.updatedAt, provider: req.provider };
      if (req.http) {
        const call = req.http;
        const stopWatching = this.watch(req, controller);
        try {
          const reply = await this.store.withSecret(item.id, (key, api) => {
            if (!api || this.now() >= req.expiresAt) throw new VaultError("invalid-request");
            return runApi(api, call, key, this.send ?? fetch, signal);
          }, provenance);
          this.shared(req);
          if (signal.aborted) throw new VaultError("access-changed");
          this.store.record("success", item.id, this.caller, describe(req) + " · HTTP " + reply.status, req.via);
          return reply;
        } finally { stopWatching(); }
      }
      const query = req.query!;
      const answer = await this.store.withSecret(item.id, key => {
        if (this.now() >= req.expiresAt) throw new VaultError("invalid-request");
        return runSearch(req.provider, query, key, this.send ?? fetch, signal);
      }, provenance);
      this.shared(req);
      if (signal.aborted) throw new VaultError("vault-locked");
      const count = answer.results.length;
      this.store.record("success", item.id, this.caller, describe(req) + " · " + count + (count === 1 ? " result" : " results"));
      return answer;
    } catch (error) {
      req.state = "failed";
      const known = error instanceof VaultError ? explained[error.code] : undefined;
      if (!this.store.protection.status().locked) {
        const reason = running?.aborted ? (running.reason?.name === "TimeoutError" ? "timed out" : "stopped")
          : known ? known.reason : error instanceof VaultError ? error.code.replaceAll("-", " ") : "stopped";
        this.store.record("failed", req.itemId, this.caller, describe(req) + " · " + reason, req.via);
      }
      if (known) throw new McpError(known.message);
      throw new McpError("Action could not complete. Check the local Vault and request a new approval.");
    } finally {
      // Long reading must not fill the list of reviewed requests.
      if (req.via && this.entries.delete(req.id)) {
        this.ended.set(req.id, req.state);
        this.trimEnded();
      }
    }
  }

  tools(): McpTool[] {
    const tools: McpTool[] = [
      {
        name: "vault_open", description: "Open the local Vault for management. Never ask for a key in chat.",
        inputSchema: schema({}),
        run: async () => { await this.launch("keys"); return { state: "opened", session: this.caller }; },
      },
      {
        name: "vault_request_save", description: "Open a private credential form. For SSH, account and database logins use provider generic and prefill.kind (ssh-login, ssh-key, account or database). For an API key, token or pat, prefill.api can suggest where the key may be sent. Suggest only known non-sensitive fields for user review. Use vault_save_local only for simple keys without prefill. Never ask for or send passwords, tokens, private keys or passphrases. Saving does not connect or sign in.",
        inputSchema: schema({ alias: str, prefill: prefillSchema, provider: { type: "string", enum: [...providerIds, "ask"], description: "Use ask to let the user select the service in a host form." } }, ["alias", "provider"]),
        run: async (args, context) => {
          if (Object.keys(args).some(k => !["alias", "provider", "prefill"].includes(k))) throw new VaultError("invalid-input");
          const alias = field(args.alias);
          let provider = args.provider;
          if (provider === "ask") {
            const result = await mcpInteractions(context).select(
              "Choose the service for the new Vault entry. Never enter a key in this form.",
              providerIds.map(providerLabel), { signal: context?.signal });
            if (result.status !== "accepted") return { state: result.status };
            provider = providerIds.find(id => providerLabel(id) === result.value);
          }
          if (!isProvider(provider) || provider === "totp") throw new VaultError("invalid-input");
          const prefill = args.prefill === undefined ? undefined : validatePrefill(args.prefill, provider);
          return this.request({ kind: "save", alias, provider, prefill });
        },
      },
      {
        name: "vault_request_status", description: "Check this session's request. While pending, waitingFor says whether the user must unlock Vault, review the request or finish private input, and expiresInSeconds how long is left. locksInSeconds appears when Vault locks sooner, which withdraws the request. saved means the user finished a save or program request. Do other work meanwhile and check now and then before it expires. approved must run before it expires. denied means the user refused, so do not repeat it unasked. expired and locked mean it was withdrawn. Ask the user before sending it again.",
        inputSchema: schema({ requestId: str }, ["requestId"]),
        run: args => this.status(args.requestId),
      },
      {
        name: "vault_search",
        description: "Find saved credentials when a normal command fails because a key or password is missing. Tools that are already signed in need no Vault. Each result has a run prefix. Put your own command after it in your terminal, choose the environment variable that program reads, and Vault fills it in for that one process. The user confirms the first use of a credential. onlyFor lists the only programs that may use it. Matches aliases, services and programs. An empty query lists all, so check it before asking the user to save a new one. Values are never returned.",
        annotations: { readOnlyHint: true },
        inputSchema: schema({ query: str }),
        run: args => this.store.search((args.query ?? "") as string)
          .map(({ id, alias, provider, api, programs }) => ({ id, alias, provider, ...(api ? { api: api.url } : {}),
            ...(programs ? { onlyFor: programs } : {}), ...(provider === "totp" ? {} : { run: runPrefix(this.caller, alias) }) })),
      },
      {
        name: "vault_request_program",
        description: "Ask the user to let one more program use a credential, after agent-vault run said it can only be used with others. Opens a local window where the user edits the list. Check vault_request_status, then run the command again.",
        inputSchema: schema({ alias: str, program: { type: "string", description: "The program name alone, for example node. No path or arguments." } }, ["alias", "program"]),
        run: args => {
          if (Object.keys(args).some(k => k !== "alias" && k !== "program")) throw new VaultError("invalid-input");
          return this.requestProgram(field(args.alias), programName(args.program));
        },
      },
      {
        name: "vault_request_authentication",
        description: "Ask the user to review an Authenticator account locally. The user enters the code directly in the trusted service. Never ask for the code or setup key. Status shown means the code was displayed, not that login succeeded.",
        inputSchema: schema({ itemId: str }, ["itemId"]),
        run: args => this.followUp(args.itemId, "authentication"),
      },
      {
        name: "vault_request_access", description: "Request one Brave Search query with a Brave Search credential. For other services use vault_request_api or the run prefix from vault_search. Wait for approved before vault_run_action.",
        inputSchema: schema({ itemId: str, query: str }, ["itemId", "query"]),
        run: args => {
          if (Object.keys(args).some(k => k !== "itemId" && k !== "query")) throw new VaultError("invalid-input");
          return this.followUp(args.itemId, "access", { query: field(args.query, 400) });
        },
      },
      {
        name: "vault_request_api",
        description: "Request one HTTPS call to any service with a saved credential. The url must be under the api address from vault_search. Vault adds the key itself. The user reviews the exact method, URL, headers and body. Never include keys or other secrets. Wait for approved, then call vault_run_action. The user can allow GET for the session. Then a GET with the same credential returns approved at once. It returns the status and reply text. Redirects are not followed.",
        inputSchema: schema({ itemId: str, method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] },
          url: { type: "string", description: "Full HTTPS URL with any query parameters." },
          headers: { type: "object", additionalProperties: str, description: "Extra headers without authentication, for example Accept." },
          body: { type: "string", description: "Request text, for example JSON." } }, ["itemId", "url"]),
        run: args => {
          const { itemId, ...http } = args;
          return this.followUp(itemId, "access", { http });
        },
      },
      {
        name: "vault_run_action", description: "Run one previously approved action once. Only the approval ID is accepted.",
        inputSchema: schema({ requestId: str }, ["requestId"]),
        run: (args, context) => {
          if (Object.keys(args).some(k => k !== "requestId")) throw new VaultError("invalid-input");
          return this.runAction(args.requestId, context?.signal);
        },
      },
    ];
    return tools.map(tool => {
      // The model may open a local window or queue a private save, but never
      // initiate device verification, change policy or reuse an old approval.
      if (["vault_open", "vault_request_save", "vault_request_program", "vault_request_status"].includes(tool.name)) return tool;
      return { ...tool, run: (args, context) => {
        if (this.store.protection.status().locked) {
          throw new McpError("Vault locked. Use vault_open and ask the user to unlock it locally.");
        }
        this.expire();
        return tool.run(args, context);
      } };
    });
  }

  close() {
    this.stop.abort();
    this.entries.clear();
    this.readable.clear();
    this.grants.clear();
    this.store.endSession(this.caller);
  }
}

/** Private UI actions. These operations are never exposed as MCP tools. */
export function editVault(store: VaultStore, requests: VaultRequests | undefined, verb: string, body: Body) {
  const id = () => field(body.id);
  switch (verb) {
    case "create":
      if (body.requestId) {
        if (!requests) throw new VaultError("invalid-request");
        requests.save(body);
      } else store.create(field(body.alias), body.provider as VaultItem["provider"], body.value, body.details, body.api, body.programs);
      break;
    case "connection": return { ok: true, connection: store.connection(id(), body.revision) };
    case "details": store.updateDetails(id(), body.details, body.revision, body.api, body.programs); break;
    case "rotate": store.rotate(id(), body.value, body.details, body.revision); break;
    case "delete": store.delete(id()); break;
    case "allow":
    case "programs":
      if (!requests) throw new VaultError("invalid-request");
      if (verb === "allow") requests.open(body);
      else requests.setPrograms(body);
      break;
    case "revoke": store.revoke(id(), field(body.caller)); break;
    case "stop-reads":
      if (!requests) throw new VaultError("invalid-caller");
      requests.stopReads(id());
      break;
    case "clear": store.clearActivity(); break;
    case "approve":
    case "deny":
      if (!requests) throw new VaultError("invalid-request");
      requests.decide(body.requestId, verb === "approve", body);
      break;
    default: throw new VaultError("invalid-request");
  }
  return { ok: true };
}
