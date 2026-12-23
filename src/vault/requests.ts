import { mcpInteractions } from "../sdk/interactions.js";
import { requestPrivateInput } from "../sdk/input-channel.js";
import { validPrivateInput } from "../sdk/private-input.js";
import { apiRequest, describeCall, describeScope, runApi, sendsKeyAs, type ApiCall } from "./api.js";
import { randomBytes, randomUUID } from "node:crypto";
import { McpError, type McpTool } from "../sdk/stdio.js";
import { isProvider, operationFor, providerIds, providerLabel, runSearch } from "./providers.js";
import { VaultError, type VaultStore, type VaultItem } from "./store.js";
import { prefillSchema, validatePrefill } from "./credentials.js";
import { consentFor, describeTask, matchesKind, parseTask, remoteActions, type RemoteConsent, type RemoteTask } from "./remote.js";

type Body = Record<string, unknown>;
type State = "pending" | "saved" | "approved" | "denied" | "expired" | "used" | "failed" | "shown" | "shared";
interface Request {
  id: string;
  caller: string;
  kind: "save" | "access" | "authentication" | "share";
  alias: string;
  provider: VaultItem["provider"];
  itemId?: string;
  query?: string;
  updatedAt?: string;
  expiresAt: number;
  state: State;
  terminal?: boolean;
  prefill?: Body;
  duration?: "once" | "session";
  delivered?: boolean;
  task?: RemoteTask;
  http?: ApiCall;
  /** Runs under a session allowance. Rechecked until the reply arrives. */
  via?: "session";
  consent?: RemoteConsent;
}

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
  if (req.task) return describeTask(req.task);
  if (req.kind === "save") return "Save credential";
  if (req.kind === "share") return "Share alias";
  if (req.kind === "authentication") return "Show verification code";
  const operation = operationFor(req.provider);
  return operation && operation.label + " · " + operation.destination;
}

/** Every MCP process gets an independent approval inbox. No client-supplied identity. */
/** Failures with a next step. Activity shows the reason, the agent gets both. */
const explained: Record<string, { reason: string; message: string }> = {
  "tls-verification-required": { reason: "tls verification required",
    message: "Vault requires TLS verification. Restore certificate checks in the host and request approval again." },
  "database-tls-missing": { reason: "server does not offer TLS",
    message: "The database server does not offer TLS. The password was not sent. Do not retry unchanged. Ask the user to turn on TLS on the server. If the saved host is 127.0.0.1 or ::1, you can request again and the user can choose to allow that connection without TLS in the local Vault window." },
  "database-tls-untrusted": { reason: "TLS certificate not verified",
    message: "The database server's TLS certificate could not be verified. The password was not sent. Do not retry unchanged. Ask the user to check that the saved host matches the certificate and that this computer trusts its issuer." },
};

export class VaultRequests {
  readonly caller = "session-" + randomBytes(8).toString("hex");
  private readonly stop = new AbortController();
  private scope?: AbortSignal;
  private readonly entries = new Map<string, Request>();
  /** Keys this session may read with, by item id. The value is the grant
   * revision, so replacing the key, changing its address or revoking the alias
   * ends the allowance. It lives in memory only and a lock clears it. */
  private readonly readable = new Map<string, string>();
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
      this.ended.set(id, state === "pending" || state === "approved" || state === "shared" ? "locked" : state);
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
    return this.store.search(this.caller, "", true).filter(item => this.mayRead(item)).map(item => item.id);
  }

  stopReads(id: string) {
    this.expire();
    const item = this.store.search(this.caller, "").find(row => row.id === id);
    if (!item || !this.mayRead(item)) throw new VaultError("access-changed");
    this.readable.delete(id);
    this.store.record("revoked", id, this.caller, describeScope(item.api!), "session");
  }

  /** The same deadline as the local window, also as a duration for the model. */
  private timing(req: Request) {
    if (req.state !== "pending" && req.state !== "approved" && !(req.state === "shared" && req.duration === "once")) return {};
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
      if (this.scope) this.store.endSession(this.caller);
      this.withdraw();
      this.scope = scope;
      scope.addEventListener("abort", () => {
        this.withdraw();
        try { this.store.endSession(this.caller); } catch { /* retry before serving the next scope */ }
      }, { once: true });
    }
    const time = this.now();
    for (const [id, req] of this.entries) {
      if (req.expiresAt > time) continue;
      if (req.state === "pending" || req.state === "approved" || (req.state === "shared" && req.duration === "once")) {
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
        if (r.kind === "share") {
          const item = this.store.shareCandidate(r.alias);
          return { ...r, alias: item?.alias ?? r.alias, provider: item?.provider,
            itemId: item?.id, updatedAt: item?.updatedAt, available: !!item && !item.grants.includes(this.caller),
            operation: undefined };
        }
        const item = r.kind === "save" ? undefined : this.current(r);
        return { ...r, task: r.task && { ...r.task }, http: r.http && structuredClone(r.http),
          sendsKeyAs: r.http && item?.api ? sendsKeyAs(item.api) : undefined,
          sessionScope: this.sessionAllowed(r) ? item?.api?.url : undefined, available: r.kind === "save" || !!item,
          operation: r.kind === "access" ? operationFor(r.provider) : undefined };
      });
  }

  /** Only reading, and only with an alias this session can already find. */
  private sessionAllowed(req: Request) {
    return req.http?.method === "GET" && req.duration === "session";
  }

  share(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "share" || (body.duration !== "once" && body.duration !== "session")) throw new VaultError("invalid-request");
    const item = this.store.reviewShare(req.alias, field(body.id), field(body.revision), this.caller, body.duration);
    Object.assign(req, { state: "shared", duration: body.duration, provider: item.provider,
      alias: item.alias, itemId: item.id, updatedAt: item.updatedAt });
  }

  private current(req: Request) {
    const item = req.duration === "once" ? this.store.shareCandidate(req.alias) :
      this.store.search(this.caller, "", true).find(v => v.id === req.itemId);
    return item && item.id === req.itemId && item.updatedAt === req.updatedAt && item.provider === req.provider ? item : undefined;
  }

  private status(id: unknown) {
    this.expire();
    const key = field(id);
    const ended = this.ended.get(key);
    if (ended) return { state: ended };
    const req = this.entries.get(key);
    if (!req) throw new McpError("Request not found. It ended a while ago or belongs to another session. Start a new request if you still need it.");
    if (req.kind !== "share" || req.state !== "shared" || req.delivered) return { state: req.state, ...this.timing(req) };
    const item = this.current(req);
    if (!item) throw new VaultError("access-changed");
    req.delivered = true;
    // Use a request-local handle. A one-off review never grants search access.
    return { state: req.state, duration: req.duration, alias: item.alias, provider: item.provider,
      itemId: req.duration === "once" ? req.id : item.id, ...(item.api ? { api: item.api.url } : {}), ...this.timing(req) };
  }

  private followUp(id: unknown, kind: "access" | "authentication", work: { query?: string; task?: RemoteTask; http?: Body } = {}) {
    const { query, task } = work;
    this.expire();
    const ticket = this.entries.get(field(id));
    const once = ticket?.kind === "share" && ticket.duration === "once" && ticket.state === "shared" && ticket.delivered;
    const item = once ? this.current(ticket) : this.store.search(this.caller, "", true).find(v => v.id === id);
    if (!item || (task ? !matchesKind(task, this.store.list().find(row => row.id === item.id)?.details?.kind)
      : kind === "access" ? !work.http && !operationFor(item.provider) :
      item.provider !== "totp" || !this.store.protection.status().method)) throw new VaultError("not-available");
    if (work.http && !item.api) {
      throw new McpError("This credential has no approved API address. Ask the user to set one in Vault under Manage → Edit details.");
    }
    const http = work.http && apiRequest(item.api!, work.http);
    const via = http?.method === "GET" && !once && this.mayRead(item) ? "session" as const : undefined;
    if (once) ticket.state = "used"; // reserve before any asynchronous window launch
    return this.request({ kind, alias: item.alias, provider: item.provider, query, task, http, via, itemId: item.id,
      updatedAt: item.updatedAt, duration: once ? "once" : "session" }, once ? ticket.expiresAt : undefined);
  }

  private get(id: unknown, state?: State) {
    this.expire();
    const req = this.entries.get(field(id));
    if (!req || (state && (state !== req.state || req.terminal))) throw new VaultError("invalid-request");
    return req;
  }

  private async request(details: Pick<Request, "kind" | "alias" | "provider" | "itemId" | "query" | "updatedAt" | "prefill" | "duration" | "task" | "http" | "via">,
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
    if (!item || (!approval.task && !(approval.http ? item.api : operationFor(item.provider)))) {
      throw new VaultError("not-available");
    }
    return item;
  }

  save(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "save" || body.provider !== req.provider) throw new VaultError("invalid-request");
    this.store.create(field(body.alias), req.provider, body.value, body.details, body.api);
    req.state = "saved";
    delete req.prefill;
  }

  reviewRemote(id: unknown) {
    const req = this.get(id, "pending");
    if (req.kind !== "access" || !req.task || !req.itemId || !req.updatedAt) throw new VaultError("invalid-request");
    this.shared(req);
    return this.store.planRemote(req.itemId, req.updatedAt, { caller: this.caller, once: req.duration === "once", task: req.task });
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
      if (req.task) req.consent = consentFor(this.reviewRemote(id), body);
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
      { caller: this.caller, check, once: req.duration === "once" });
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
    if (req.kind !== "access" || !(req.query || req.http || (req.task && req.consent)) || !req.itemId || !req.updatedAt) {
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
      if (req.task && req.consent) {
        if (this.now() >= req.expiresAt) throw new VaultError("invalid-request");
        const stopWatching = this.watch(req, controller);
        try {
          const result = await this.store.executeRemote(item.id, req.updatedAt,
            { caller: this.caller, once: req.duration === "once", task: req.task }, req.consent, signal);
          this.shared(req);
          if (signal.aborted || this.now() >= req.expiresAt) throw new VaultError("invalid-request");
          this.store.record("success", item.id, this.caller, describe(req));
          return result;
        } finally { stopWatching(); }
      }
      // A host can inherit development-only Node settings. Never send a
      // credential through the default transport with TLS verification off.
      if (!this.send && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
        throw new VaultError("tls-verification-required");
      }
      const provenance = { caller: this.caller, updatedAt: req.updatedAt, provider: req.provider, once: req.duration === "once" };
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
        name: "vault_open", description: "Open the local Vault for management. Use vault_request_share for a specific public alias. Never ask for a key in chat.",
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
        name: "vault_request_share", description: "Ask locally for one public alias by exact name, even when locked. The user decides once, session or deny. Check vault_request_status for the approved itemId. Never send a key or password.",
        inputSchema: schema({ alias: str }, ["alias"]),
        run: args => {
          if (Object.keys(args).some(k => k !== "alias")) throw new VaultError("invalid-input");
          return this.request({ kind: "share", alias: field(args.alias), provider: "generic" });
        },
      },
      {
        name: "vault_request_status", description: "Check this session's request. While pending, waitingFor says whether the user must unlock Vault, review the request or finish private input, and expiresInSeconds how long is left. locksInSeconds appears when Vault locks sooner, which withdraws the request. Do other work meanwhile and check now and then before it expires. approved must run before it expires. denied means the user refused, so do not repeat it unasked. expired and locked mean it was withdrawn. Ask the user before sending it again. An approved share returns an itemId once. A one-time handle allows one follow-up request for a supported operation.",
        inputSchema: schema({ requestId: str }, ["requestId"]),
        run: args => this.status(args.requestId),
      },
      {
        name: "vault_search", description: "Find aliases allowed for this session. For a private alias use vault_request_share. One-time shares are never listed.",
        annotations: { readOnlyHint: true },
        inputSchema: schema({ query: str }),
        run: args => this.store.search(this.caller, (args.query ?? "") as string)
          .map(({ id, alias, provider, api }) => ({ id, alias, provider, ...(api ? { api: api.url } : {}) })),
      },
      {
        name: "vault_request_authentication",
        description: "Ask the user to review a shared Authenticator account locally. The user enters the code directly in the trusted service. Never ask for the code or setup key. Status shown means the code was displayed, not that login succeeded.",
        inputSchema: schema({ itemId: str }, ["itemId"]),
        run: args => this.followUp(args.itemId, "authentication"),
      },
      {
        name: "vault_request_access", description: "Request one locally reviewed action. SSH: ssh-disk for /, ssh-service with service name (no .service suffix). PostgreSQL, MySQL, MariaDB: db-check, db-count with table, db-nulls with table and column. For Brave Search send only itemId and query. For other API keys use vault_request_api. Never send commands, SQL, targets or secrets. Wait for approved before vault_run_action.",
        inputSchema: schema({ itemId: str, query: str, action: { type: "string", enum: [...remoteActions] },
          table: str, column: str, service: str }, ["itemId"]),
        run: args => {
          if (args.action !== undefined) return this.followUp(args.itemId, "access", { task: parseTask(args) });
          if (Object.keys(args).some(k => k !== "itemId" && k !== "query")) throw new VaultError("invalid-input");
          return this.followUp(args.itemId, "access", { query: field(args.query, 400) });
        },
      },
      {
        name: "vault_request_api",
        description: "Request one HTTPS call to any service with a shared credential. The url must be under the api address from vault_search or vault_request_status. Vault adds the key itself. The user reviews the exact method, URL, headers and body. Never include keys or other secrets. Wait for approved, then call vault_run_action. The user can allow GET for the session. Then a GET with the same credential returns approved at once. It returns the status and reply text. Redirects are not followed.",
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
      if (["vault_open", "vault_request_save", "vault_request_share", "vault_request_status"].includes(tool.name)) return tool;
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
      } else store.create(field(body.alias), body.provider as VaultItem["provider"], body.value, body.details, body.api);
      break;
    case "connection": return { ok: true, connection: store.connection(id(), body.revision) };
    case "details": store.updateDetails(id(), body.details, body.revision, body.api); break;
    case "rotate": store.rotate(id(), body.value, body.details, body.revision); break;
    case "delete": store.delete(id()); break;
    case "share":
      if (!requests) throw new VaultError("invalid-caller");
      requests.share(body);
      break;
    case "revoke": store.revoke(id(), field(body.caller)); break;
    case "stop-reads":
      if (!requests) throw new VaultError("invalid-caller");
      requests.stopReads(id());
      break;
    case "clear": store.clearActivity(); break;
    case "review-action":
      if (!requests) throw new VaultError("invalid-request");
      return { ok: true, plan: requests.reviewRemote(body.requestId) };
    case "approve":
    case "deny":
      if (!requests) throw new VaultError("invalid-request");
      requests.decide(body.requestId, verb === "approve", body);
      break;
    default: throw new VaultError("invalid-request");
  }
  return { ok: true };
}
