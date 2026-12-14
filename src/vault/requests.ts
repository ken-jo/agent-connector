import { mcpInteractions } from "../sdk/interactions.js";
import { requestPrivateInput } from "../sdk/input-channel.js";
import { validPrivateInput } from "../sdk/private-input.js";
import { randomBytes, randomUUID } from "node:crypto";
import { McpError, type McpTool } from "../manager/stdio.js";
import { VaultError, type VaultStore, type VaultItem } from "./store.js";

type Body = Record<string, unknown>;
type State = "pending" | "saved" | "approved" | "denied" | "expired" | "used" | "failed";
interface Request {
  id: string;
  caller: string;
  kind: "save" | "access";
  alias: string;
  provider: VaultItem["provider"];
  itemId?: string;
  query?: string;
  updatedAt?: string;
  expiresAt: number;
  state: State;
  terminal?: boolean;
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

// Fixed provider operation. Requesters cannot supply a URL, auth header, or executable.
async function braveSearch(query: string, key: string, send: typeof fetch) {
  const response = await send("https://api.search.brave.com/res/v1/web/search", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-Subscription-Token": key },
    body: JSON.stringify({ q: query, count: 5 }),
  });
  if (!response.ok) throw new VaultError("provider-error");
  const data = await response.json() as {web?: {results?: {title?: string; url?: string}[]}};
  const results = (data.web?.results ?? []).slice(0, 5).flatMap(row => {
    if (typeof row.title !== "string" || typeof row.url !== "string" || !/^https?:\/\//.test(row.url)) return [];
    return [{ title: row.title.slice(0, 240), url: row.url.slice(0, 2048) }];
  });
  if (JSON.stringify(results).includes(key)) throw new VaultError("provider-error");
  return { results };
}

/** Every MCP process gets an independent approval inbox. No client-supplied identity. */
export class VaultRequests {
  readonly caller = "session-" + randomBytes(8).toString("hex");
  private readonly stop = new AbortController();
  private readonly entries = new Map<string, Request>();

  constructor(
    readonly store: VaultStore,
    private readonly launch: (page: "approvals" | "keys") => Promise<void>,
    private readonly send: typeof fetch = fetch,
    private readonly now = Date.now,
  ) {}

  private expire() {
    const time = this.now();
    for (const [id, req] of this.entries) {
      if (req.expiresAt > time) continue;
      if (req.state === "pending" || req.state === "approved") {
        req.state = "expired";
        this.store.record("expired", req.itemId ?? "", this.caller);
      }
      if (time - req.expiresAt > 300_000) this.entries.delete(id);
    }
  }

  pending() {
    this.expire();
    return Array.from(this.entries.values()).filter(r => r.state === "pending" && !r.terminal);
  }

  private get(id: unknown, state?: State) {
    this.expire();
    const req = this.entries.get(field(id));
    if (!req || (state && (state !== req.state || req.terminal))) throw new VaultError("invalid-request");
    return req;
  }

  private async request(details: Pick<Request, "kind" | "alias" | "provider" | "itemId" | "query" | "updatedAt">) {
    this.expire();
    if ([...this.entries.values()].filter(r => r.state === "pending").length >= 5 || this.entries.size >= 100) throw new McpError("Request limit reached.");
    const req: Request = { ...details, caller: this.caller, id: randomUUID(), expiresAt: this.now() + 300_000, state: "pending" };
    this.entries.set(req.id, req);
    if (req.kind === "save" && validPrivateInput(req)) {
      req.terminal = true;
      // Leave slow prompts active without blocking the serialized MCP transport.
      const completion = requestPrivateInput("agent-vault", req, this.stop.signal).then(result => {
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
      if (outcome !== "unavailable") {
        if (outcome === "pending") void completion.then(result => {
          if (result === "unavailable") req.state = "failed";
        });
        return { requestId: req.id, state: req.state, outcome, channel: "terminal", expiresAt: req.expiresAt };
      }
      delete req.terminal;
    }
    try { await this.launch("approvals"); }
    catch { this.entries.delete(req.id); throw new McpError("Local Vault UI unavailable. Start vault tui in an interactive terminal and retry with a simple public alias."); }
    return { requestId: req.id, state: req.state, expiresAt: req.expiresAt };
  }

  private shared(id: unknown, updatedAt?: string) {
    const item = this.store.search(this.caller, "", true).find(v => v.id === id);
    if (!item || item.provider !== "brave-search" || (updatedAt && item.updatedAt !== updatedAt)) {
      throw new VaultError("not-available");
    }
    return item;
  }

  save(body: Body) {
    const req = this.get(body.requestId, "pending");
    if (req.kind !== "save" || body.provider !== req.provider) throw new VaultError("invalid-request");
    const item = this.store.create(field(body.alias), req.provider, body.value as string, body.details);
    req.state = "saved";
    if (body.share === true) this.store.grant(item.id, this.caller);
  }

  decide(id: unknown, allow: boolean) {
    const req = this.get(id, "pending");
    if (allow) {
      if (req.kind !== "access") throw new VaultError("invalid-request");
      this.shared(req.itemId, req.updatedAt);
    }
    const state = allow ? "approved" : "denied";
    this.store.record(state, req.itemId ?? "", this.caller);
    req.state = state;
  }

  private async runAction(id: unknown) {
    const req = this.get(id, "approved");
    if (req.kind !== "access" || !req.query || !req.itemId || !req.updatedAt) throw new VaultError("invalid-request");
    req.state = "used"; // consume before async I/O, even when the provider fails
    try {
      const item = this.shared(req.itemId, req.updatedAt);
      const answer = await this.store.withSecret(item.id, key => braveSearch(req.query!, key, this.send),
        { caller: this.caller, updatedAt: req.updatedAt });
      this.shared(item.id, req.updatedAt);
      this.store.record("success", item.id, this.caller);
      return answer;
    } catch {
      req.state = "failed";
      this.store.record("failed", req.itemId, this.caller);
      throw new McpError("Action could not complete. Check the local Vault and request a new approval.");
    }
  }

  tools(): McpTool[] {
    return [
      {
        name: "vault_open", description: "Open the local Vault so the user can share aliases with this session. Never ask for a key in chat.",
        inputSchema: schema({}),
        run: async () => { await this.launch("keys"); return { state: "opened", session: this.caller }; },
      },
      {
        name: "vault_request_save", description: "Prefer vault_save_local when available. Otherwise request a private save via the running Vault TUI or browser. Only check status for pending requests. Supply only a public label and service. Never send a key.",
        inputSchema: schema({ alias: str, provider: { type: "string", enum: ["generic", "brave-search", "ask"], description: "Use ask to let the user select the service in a host form." } }, ["alias", "provider"]),
        run: async (args, context) => {
          const alias = field(args.alias);
          let provider = args.provider;
          if (provider === "ask") {
            const result = await mcpInteractions(context).select(
              "Choose the service for the new Vault entry. Never enter a key in this form.",
              ["Storage only", "Brave Search"], { signal: context?.signal });
            if (result.status !== "accepted") return { state: result.status };
            provider = result.value === "Brave Search" ? "brave-search" : "generic";
          }
          if (provider !== "generic" && provider !== "brave-search") throw new VaultError("invalid-input");
          return this.request({ kind: "save", alias, provider });
        },
      },
      {
        name: "vault_request_status", description: "Check this session's save or approval request.",
        inputSchema: schema({ requestId: str }, ["requestId"]),
        run: args => ({ state: this.get(args.requestId).state }),
      },
      {
        name: "vault_search", description: "Find aliases shared with this session. A private save in any host stays hidden until the user shares the alias via vault_open. Generic keys are storage only.",
        inputSchema: schema({ query: str }),
        run: args => this.store.search(this.caller, (args.query ?? "") as string).map(({id,alias,provider}) => ({id,alias,provider})),
      },
      {
        name: "vault_request_access", description: "Request one Brave web search for the exact query shown to the user. No private data in query.",
        inputSchema: schema({ itemId: str, query: str }, ["itemId", "query"]),
        run: args => {
          const item = this.shared(args.itemId);
          return this.request({ kind: "access", alias: item.alias, provider: item.provider,
            query: field(args.query, 400), itemId: item.id, updatedAt: item.updatedAt });
        },
      },
      {
        name: "vault_run_action", description: "Run one previously approved search once. Only the approval ID is accepted.",
        inputSchema: schema({ requestId: str }, ["requestId"]),
        run: args => this.runAction(args.requestId),
      },
    ];
  }

  close() {
    this.stop.abort();
    this.entries.clear();
    for (const item of this.store.search(this.caller, "")) this.store.revoke(item.id, this.caller);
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
      } else store.create(field(body.alias), body.provider as VaultItem["provider"], body.value as string, body.details);
      break;
    case "details": store.updateDetails(id(), body.details, body.revision); break;
    case "rotate": store.rotate(id(), body.value as string, body.details); break;
    case "delete": store.delete(id()); break;
    case "grant":
      if (!requests || body.caller !== requests.caller) throw new VaultError("invalid-caller");
      store.grant(id(), requests.caller);
      break;
    case "revoke": store.revoke(id(), field(body.caller)); break;
    case "clear": store.clearActivity(); break;
    case "approve":
    case "deny":
      if (!requests) throw new VaultError("invalid-request");
      requests.decide(body.requestId, verb === "approve");
      break;
    default: throw new VaultError("invalid-request");
  }
  return { ok: true };
}
