import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocal } from "../../src/local/server.js";
import { LaunchCodes } from "../../src/local/launch.js";
import { openSession } from "./launch.js";
import { VaultStore } from "../../src/vault/store.js";
import { VaultRequests } from "../../src/vault/requests.js";

const value = "ac-test-local-synthetic-only";
let root: string;
let store: VaultStore;
let app: Awaited<ReturnType<typeof startLocal>> | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-local-ui-"));
  for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"]) vi.stubEnv(name, root);
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", join(root, "data"));
  const records = new Map<string, string>();
  store = new VaultStore(root, { platform: "linux", exec: (_bin, args, opts) => {
    const id = args.at(-1)!;
    if (args[0] === "store") records.set(id, opts.input!);
    if (args[0] === "clear") records.delete(id);
    return { status: 0, stdout: args[0] === "lookup" ? records.get(id) ?? "" : "", stderr: "" };
  } });
});
afterEach(() => {
  app?.close();
  app = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function client(url: string) {
  const { origin, token } = await openSession(url);
  return async (path: string, body?: unknown) => {
    const response = await fetch(origin + "/api/" + path, {
      method: body ? "POST" : "GET", headers: { "X-AC-Local": token!, Origin: origin, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    expect(text).not.toContain(value);
    return { status: response.status, data: JSON.parse(text) };
  };
}

function invoke(requests: VaultRequests, name: string, args: Record<string, unknown>) {
  return Promise.resolve().then(() => requests.tools().find(t => t.name === name)!.run(args)) as Promise<any>;
}

it("serves only the chosen local UI, requires the launch capability and never returns input", async () => {
  app = await startLocal({ mode: "vault", store });
  const { origin } = new URL(app.url);
  const api = await client(app.url);
  expect((await fetch(origin + "/")).status).toBe(404);
  expect((await fetch(origin + "/vault")).status).toBe(200);
  expect((await fetch(origin + "/api/vault")).status).toBe(403);
  expect((await fetch(origin + "/vault", { headers: { Origin: "https://example.org" } })).status).toBe(403);
  expect((await api("inventory")).status).toBe(404);
  expect((await api("vault/create", { alias: "Company", provider: "generic", value })).data.ok).toBe(true);
  const { items } = (await api("vault")).data;
  expect(items).toHaveLength(1);
  expect((await api("vault/grant", {id: items[0].id,caller:"invalid"})).status).toBe(400);
  expect((await api("vault/rotate", {id: items[0].id,value:value+"-2"})).data.ok).toBe(true);
  expect((await api("vault/delete", {id: items[0].id})).data.ok).toBe(true);
  expect((await api("vault")).data.items).toEqual([]);
});

it("accepts a launch link once and never as a session token", async () => {
  app = await startLocal({ mode: "vault", store });
  const { origin, hash } = new URL(app.url);
  const code = new URLSearchParams(hash.slice(1)).get("launch")!;
  const read = (token: string) => fetch(origin + "/api/vault", { headers: { "X-AC-Local": token } });
  expect((await read(code)).status).toBe(403);
  const { token } = await openSession(app.url);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(token).not.toBe(code);
  expect((await read(token!)).status).toBe(200);
  expect(await openSession(app.url)).toMatchObject({ status: 403, error: "launch-reused" });
  expect((await read(token!)).status).toBe(403);
  expect(await openSession(origin + "/vault#launch=unknown")).toMatchObject({ status: 403, error: "invalid-launch" });
});

it("withdraws approvals when a second reader redeems the same link", async () => {
  const open = vi.fn(async (_url: string) => {});
  app = await startLocal({ mode: "vault-mcp", store, open });
  store.create("Search", "brave-search", value);
  const { requestId } = await invoke(app.requests!, "vault_request_share", { alias: "Search" });
  const link = open.mock.calls[0]![0];
  const api = await client(link);
  const [req] = (await api("vault")).data.requests;
  expect((await api("vault/share", { requestId, id: req.itemId, revision: req.updatedAt, duration: "session" })).status).toBe(200);
  expect(await invoke(app.requests!, "vault_search", {})).toHaveLength(1);
  expect((await openSession(link)).error).toBe("launch-reused");
  expect(await invoke(app.requests!, "vault_search", {})).toEqual([]);
  expect(await invoke(app.requests!, "vault_request_status", { requestId })).toEqual({ state: "locked" });
  // A new request opens a new link and starts over.
  await invoke(app.requests!, "vault_request_share", { alias: "Search" });
  expect((await (await client(open.mock.calls[1]![0]))("vault")).data.requests).toHaveLength(1);
});

it("expires an unused launch link on either clock, but never forgets a used one", () => {
  const page = "a".repeat(64);
  let wall = 0, monotonic = 0;
  const codes = new LaunchCodes(1000, () => wall, () => monotonic);
  const slept = codes.issue();
  wall = 1000;
  expect(codes.redeem(slept, page)).toEqual({ error: "invalid-launch" });
  const clockChanged = codes.issue();
  monotonic = 1000;
  expect(codes.redeem(clockChanged, page)).toEqual({ error: "invalid-launch" });

  const code = codes.issue();
  const { token } = codes.redeem(code, page) as { token: string };
  wall = monotonic = 1_000_000;
  codes.issue();
  expect(codes.redeem(code, page)).toEqual({ token });
  expect(codes.refusal(token)).toBeUndefined();
  expect(codes.redeem(code, "b".repeat(64))).toEqual({ error: "launch-reused" });
  expect(codes.refusal(token)).toBe("launch-reused");
  expect(codes.redeem(code, page)).toEqual({ error: "launch-reused" });
});

it("applies a user-chosen project and exclusions without executing connector code", async () => {
  const project = join(root, "repo");
  mkdirSync(join(project, ".cursor"), { recursive: true });
  writeFileSync(join(project, ".cursor/mcp.json"), JSON.stringify({mcpServers:{example:{command:"node",env:{TEST:value}}}}));
  writeFileSync(join(project, "agent-connector.config.js"), 'throw Error("must not load")');
  app = await startLocal({mode:"manager",store});
  const api = await client(app.url);
  const { hosts } = (await api("settings")).data;
  const featured = hosts.filter((host: {featured: boolean}) => host.featured);
  expect(featured).toHaveLength(29);
  expect(featured.map((host: {id: string}) => host.id)).toEqual(expect.arrayContaining(["cursor", "kiro", "kilo", "windsurf"]));
  expect(hosts.length).toBeGreaterThan(featured.length);
  expect((await api("settings",{project:"relative",exclude:[]})).status).toBe(400);
  expect((await api("settings",{project,exclude:[]})).status).toBe(200);
  expect((await api("inventory")).data.servers).toContainEqual(expect.objectContaining({name:"example",scope:"project"}));
  await api("settings",{project,exclude:["cursor"]});
  expect((await api("inventory")).data.servers).not.toContainEqual(expect.objectContaining({host:"cursor"}));
  expect((await api("usage?days=0")).status).toBe(400);
  expect((await api("usage?days=7&host=cursor")).data.sources).toEqual([]);
});

it("keeps the browser save private until sharing, and exposes only status to MCP", async () => {
  const open = vi.fn(async (_url:string) => {});
  app = await startLocal({mode:"vault-mcp",store,open});
  const r = app.requests!;
  const request = await invoke(r,"vault_request_save",{alias:"Search",provider:"brave-search"});
  expect(JSON.stringify(request)).not.toContain("launch");
  const api = await client(open.mock.calls[0]![0]);
  const id = request.requestId;
  expect((await api("vault")).data.requests[0].id).toBe(id);
  expect((await api("vault/create",{requestId:id,alias:"My search",provider:"brave-search",value,share:false})).status).toBe(200);
  expect(await invoke(r,"vault_request_status",{requestId:id})).toEqual({state:"saved"});
  expect(await invoke(r,"vault_search",{})).toEqual([]);
  const item = store.list()[0]!;
  expect((await api("vault/grant",{id:item.id,caller:r.caller})).status).toBe(400);
  const share = await invoke(r, "vault_request_share", { alias: item.alias });
  expect((await api("vault/share", { requestId: share.requestId, id: item.id, revision: item.updatedAt, duration: "session" })).status).toBe(200);
  expect(await invoke(r,"vault_search",{query:"my"})).toEqual([{id:item.id,provider:"brave-search",alias:"My search"}]);
  const access = await invoke(r,"vault_request_access",{itemId:item.id,query:"release notes"});
  expect((await api("vault/deny",{requestId:access.requestId})).status).toBe(200);
  await expect(invoke(r,"vault_run_action",{requestId:access.requestId})).rejects.toThrow();
  app.close();
  app = undefined;
  expect(store.list()[0]!.grants).toEqual([]);
});

it("binds approval to a query, one session, one operation and the current key", async () => {
  let now = 1000;
  const send = vi.fn(async (_url: string | URL | Request, _opts?: RequestInit) =>
    new Response(JSON.stringify({web:{results:[{title:"Example",url:"https://example.org",other:value}]}})));
  const a = new VaultRequests(store, async ()=>{}, send, ()=>now);
  const b = new VaultRequests(store, async ()=>{}, send, ()=>now);
  const item = store.create("Search","brave-search",value);
  store.grant(item.id,a.caller);
  const access = () => invoke(a,"vault_request_access",{itemId:item.id,query:"topic"});
  const first = await access();
  await expect(invoke(a,"vault_run_action",{ requestId: first.requestId })).rejects.toThrow();
  a.decide(first.requestId,true);
  await expect(invoke(b,"vault_run_action",{ requestId: first.requestId })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const result = await invoke(a,"vault_run_action",{ requestId: first.requestId });
  expect(result.results).toEqual([{title:"Example",url:"https://example.org"}]);
  expect(send.mock.calls[0]![0]).toBe("https://api.search.brave.com/res/v1/web/search");
  expect(JSON.parse(send.mock.calls[0]![1]!.body as string).q).toBe("topic");
  await expect(invoke(a,"vault_run_action",{ requestId: first.requestId })).rejects.toThrow();
  const rotated = await access();
  a.decide(rotated.requestId,true);
  store.rotate(item.id,value+"2");
  await expect(invoke(a,"vault_run_action",{ requestId: rotated.requestId })).rejects.toThrow();
  const late = await access();
  now += 301000;
  expect(await invoke(a,"vault_request_status",late)).toEqual({state:"expired"});
  expect(()=>a.decide(late.requestId,true)).toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(store.activity())).not.toContain(value);
});

it("routes independent MCP sessions to a common terminal without sharing values or opening a browser", async () => {
  const { listenForPrivateInput } = await import("../../src/sdk/index.js");
  const { saveFromPrompt } = await import("../../src/vault/terminal.js");
  const open = vi.fn(async () => {});
  const receiver = await listenForPrivateInput("agent-vault", ({ alias, provider }, signal) =>
    saveFromPrompt(alias, provider, async () => alias === "cancel" ? undefined : value, store, signal));
  try {
    for (const alias of ["first", "second", "cancel", "first"]) {
      const session = new VaultRequests(store, open);
      const response = await invoke(session, "vault_request_save", { alias, provider: "generic" });
      expect(response.channel).toBe("terminal");
      expect(response.state).toBe(response.outcome === "duplicate" ? "failed" : alias === "cancel" ? "denied" : "saved");
      expect(JSON.stringify(response)).not.toContain(value);
      expect(await invoke(session, "vault_search", {})).toEqual([]);
      expect(session.pending()).toEqual([]);
      session.close();
    }
    expect(store.list()).toHaveLength(2);
    expect(open).not.toHaveBeenCalled();
  } finally { receiver.close(); }
});

it("offers only public service choices in host forms, then opens private input separately", async () => {
  const launch = vi.fn(async () => {});
  const session = new VaultRequests(store, launch);
  const save = session.tools().find(t => t.name === "vault_request_save")!;
  const args = { alias: "Work", provider: "ask" };
  const signal = new AbortController().signal;
  expect(await save.run(args)).toEqual({ state: "unavailable" });
  expect(await save.run(args, { signal, elicit: async () => ({ action: "cancel" }) })).toEqual({ state: "cancelled" });
  expect(launch).not.toHaveBeenCalled();
  const elicit = vi.fn(async (_params: unknown) => ({ action: "accept", content: { choice: "Brave Search" } }));
  expect(await save.run(args, { signal, elicit })).toMatchObject({ state: "pending" });
  expect(launch).toHaveBeenCalledOnce();
  expect(session.pending()[0]?.provider).toBe("brave-search");
  expect(elicit.mock.calls[0]?.[0]).toMatchObject({ requestedSchema: {
    properties: { choice: { enum: ["Any service", "Brave Search"] } },
  } });
  session.close();
});


it.each(["manager", "vault", "vault-mcp"] as const)("ships the offline shell and only the intended views in %s", async mode => {
  app = await startLocal({ mode, store });
  const { origin } = new URL(app.url);
  const pages = mode === "manager" ? ["/", "/vault"] : ["/vault"];
  for (const path of pages) {
    const response = await fetch(origin + path);
    expect(response.headers.get("content-security-policy")).toContain("connect-src 'self'");
    const html = await response.text();
    expect(html).toContain('id="theme"');
    expect(html).toContain('href="/local.css"');
    expect(html).toContain('src="/local.js"');
    const files = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:js|css))"/g)];
    expect(files).toHaveLength(4);
    for (const [, name] of files) {
      const asset = await fetch(origin + name);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain(name!.endsWith(".css") ? "text/css" : "text/javascript");
      expect(await asset.text()).not.toContain(value);
    }
  }
  if (mode !== "manager") expect((await fetch(origin + "/manager.js")).status).toBe(404);
});

it("isolates an OMP terminal save from each new MCP session until explicitly shared", async () => {
  const { saveFromPrompt } = await import("../../src/vault/terminal.js");
  expect(await saveFromPrompt("shared-demo", "brave-search", async () => value, store)).toBe("saved");
  const send = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
    expect(new Headers(options?.headers).get("X-Subscription-Token")).toBe(value);
    return new Response(JSON.stringify({ web: { results: [] } }));
  });
  const first = new VaultRequests(store, async () => {}, send);
  const second = new VaultRequests(store, async () => {}, send);
  const { id, updatedAt } = store.list()[0]!;
  const details = { kind: "api-key", tags: ["local"], scopes: ["read:search"] };
  store.updateDetails(id, details, updatedAt);
  expect(await invoke(first, "vault_search", {})).toEqual([]);
  store.grant(id, first.caller);
  expect(await invoke(first, "vault_search", {})).toEqual([{ id, alias: "shared-demo", provider: "brave-search" }]);
  expect(await invoke(second, "vault_search", {})).toEqual([]);
  const request = await invoke(first, "vault_request_access", { itemId: id, query: "example" });
  first.decide(request.requestId, true);
  expect(await invoke(first, "vault_run_action", { requestId: request.requestId })).toEqual({ results: [] });
  await expect(invoke(first, "vault_run_action", { requestId: request.requestId })).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  first.close();
  second.close();
});

it("accepts a single reviewed registration edit from the manager only", async () => {
  const path = join(root, ".codex", "config.toml");
  mkdirSync(join(root, ".codex"));
  const contents = '[mcp_servers.demo]\ncommand = "node"\n# preserve\n[mcp_servers.demo.env]\nEXAMPLE = "' + value + '"\n';
  writeFileSync(path, contents);
  app = await startLocal({ mode: "manager", store });
  const api = await client(app.url);
  const edit = async () => (await api("inventory")).data.servers.find((s: {host:string}) => s.host === "codex").edit;
  const first = await edit();
  expect(first.enabled).toBe(true);
  writeFileSync(path, contents + "# changed\n");
  expect((await api("server-toggle", first)).status).toBe(400);
  const second = await edit();
  expect((await api("server-toggle", second)).status).toBe(200);
  expect((await api("server-toggle", second)).status).toBe(400);
  expect((await edit()).enabled).toBe(false);
  const stale = await edit();
  await api("settings", { project: "", exclude: ["codex"] });
  expect((await api("server-toggle", stale)).status).toBe(400);
  app.close();
  app = await startLocal({mode:"vault",store});
  expect((await (await client(app.url))("server-toggle", stale)).status).toBe(404);
});

it.each(["vault", "manager", "vault-mcp"] as const)("protects the local %s API and keeps verification user-driven", async mode => {
  const verify = vi.fn(async () => "verified" as const);
  const guarded = new VaultStore(root, { platform: "darwin", verify });
  store.create("Hidden metadata", "generic", value);
  app = await startLocal({ mode, store: guarded, open: async () => {} });
  const api = await client(app.url);
  const locked = (await api("vault")).data;
  expect(Object.keys(locked).sort()).toEqual(["manager", "protection"]);
  expect(locked.protection.locked).toBe(true);
  expect((await api("vault/create", { alias: "hidden", value, provider: "generic" })).status).toBe(423);
  if (app.requests) {
    const tools = app.requests.tools().map(tool => tool.name);
    expect(tools).not.toContain("vault_unlock");
    await invoke(app.requests, "vault_open", {});
    await expect(invoke(app.requests, "vault_search", {})).rejects.toThrow("Vault locked");
  }
  expect(verify).not.toHaveBeenCalled();
  expect((await api("vault/unlock", {})).status).toBe(200);
  expect((await api("vault")).data.items[0].alias).toBe("Hidden metadata");
  expect((await api("vault/interval", { minutes: 0 })).status).toBe(400);
  expect((await api("vault/interval", { minutes: 15 })).data.protection).toMatchObject({ minutes: 15, locked: true });
  await api("vault/unlock", {});
  await api("vault/lock", {});
  expect((await api("vault")).data.items).toBeUndefined();
});

it("invalidates a one-use MCP approval across lock and reauthentication", async () => {
  const guarded = new VaultStore(root, { platform: "win32", verify: async () => "verified" });
  const send = vi.fn();
  const agent = new VaultRequests(guarded, async () => {}, send);
  const item = store.create("shared", "brave-search", value);
  await guarded.protection.unlock();
  guarded.grant(item.id, agent.caller);
  const pending = await invoke(agent, "vault_request_access", { itemId: item.id, query: "example" });
  agent.decide(pending.requestId, true);
  const second = new VaultStore(root, { platform: "win32" });
  second.lockAll();
  await expect(invoke(agent, "vault_run_action", { requestId: pending.requestId })).rejects.toThrow("Vault locked");
  await guarded.protection.unlock();
  await expect(invoke(agent, "vault_run_action", { requestId: pending.requestId })).rejects.toThrow("invalid-request");
  expect(await invoke(agent,"vault_search",{})).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  guarded.lockAll();
  agent.close();
  expect(store.list()[0]?.grants).toEqual([]);
});

it("offers a non-secret editable credential draft and returns no connection details to the host", async () => {
  const open = vi.fn(async (_url:string) => {});
  app = await startLocal({mode:"vault-mcp",store,open});
  const session = app.requests!;
  const prefill = { kind:"ssh-login", host:"dev.example.test", port:22, username:"dev", tags:["cloud"], scopes:["read"], expiresOn:"2099-11-10" };
  const request = await invoke(session,"vault_request_save",{alias:"Dev",provider:"generic",prefill});
  expect(Object.keys(request).sort()).toEqual(["expiresAt","expiresInSeconds","requestId","state","waitingFor"]);
  const api = await client(open.mock.calls[0]![0]);
  const requestId = request.requestId;
  expect((await api("vault")).data.requests[0].prefill).toEqual(prefill);
  const connection = { host:prefill.host, port:2222, username:"corrected" };
  expect((await api("vault/create",{requestId, alias:"Local",provider:"generic",
    details:{kind:prefill.kind, tags:[], scopes:[]}, value:{connection,password:value}, share:true})).status).toBe(200);
  const item = store.list()[0]!;
  expect((await api("vault/connection",{id:item.id, revision:item.updatedAt})).data).toEqual({ok:true,connection});
  expect((await api("vault")).data.requests).toEqual([]);
  expect(await invoke(session,"vault_search",{})).toEqual([]);
  expect(await invoke(session,"vault_request_status",{requestId})).toEqual({state:"saved"});
  await expect(invoke(session,"vault_request_access",{itemId:item.id,query:"test"})).rejects.toThrow();
});
it("strictly rejects secret arguments, unexpected fields and malformed suggestions before launch", async () => {
  const launch = vi.fn(async () => {});
  const session = new VaultRequests(store,launch);
  for (const fields of [{password:value},{privateKey:value},{passphrase:value},{value},{port:65536},{port:"22"},
    {username:"x\ny"},{kind:"totp"},{host:"ssh://a:b@domain"},{kind:"account",url:"https://a:b@domain"},
    {kind:"account",url:"https://login.example/?key=x"},{kind:"database",engine:"bogus"},{expiresOn:"2026-02-30"},
    {kind:"pat",tags:[value+" bad"]},{kind:"api-key",host:"dev"}]) {
    await expect(invoke(session,"vault_request_save",{alias:"Demo",provider:"generic",prefill:{kind:"ssh-key",...fields}})).rejects.toThrow();
  }
  await expect(invoke(session,"vault_request_save",{alias:"Demo",provider:"generic",password:value})).rejects.toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(session.pending()).toEqual([]);
});

it("discloses a one-time reference only after a local decision and binds it to one follow-up", async () => {
  const send = vi.fn(async () => Response.json({ web: { results: [] } }));
  const a = new VaultRequests(store, async () => {}, send);
  const b = new VaultRequests(store, async () => {}, send);
  const key = store.create("Search", "brave-search", value);
  const request = await invoke(a, "vault_request_share", { alias: "Search" });
  expect(Object.keys(request).sort()).toEqual(["expiresAt", "expiresInSeconds", "requestId", "state", "waitingFor"]);
  const decision = { requestId: request.requestId, id: key.id, revision: key.updatedAt, duration: "once" };
  expect(() => b.share(decision)).toThrow("invalid-request");
  a.share(decision);
  expect(() => a.share(decision)).toThrow("invalid-request");
  const result = await invoke(a, "vault_request_status", request);
  const left = { expiresAt: request.expiresAt, expiresInSeconds: expect.any(Number) };
  expect(result).toEqual({ state: "shared", duration: "once", itemId: request.requestId, alias: key.alias, provider: key.provider, ...left });
  expect(await invoke(a, "vault_request_status", request)).toEqual({ state: "shared", ...left });
  expect(await invoke(a, "vault_search", {})).toEqual([]);
  expect(store.list()[0]!.grants).toEqual([]);
  const use = { itemId: result.itemId, query: "example" };
  await expect(invoke(b, "vault_request_access", use)).rejects.toThrow();
  const access = await invoke(a, "vault_request_access", use);
  await expect(invoke(a, "vault_request_access", use)).rejects.toThrow();
  expect(a.pending()[0]?.available).toBe(true);
  await expect(invoke(a, "vault_run_action", { requestId: access.requestId })).rejects.toThrow();
  a.decide(access.requestId, true);
  expect(await invoke(a, "vault_run_action", { requestId: access.requestId })).toEqual({ results: [] });
  await expect(invoke(a, "vault_run_action", { requestId: access.requestId })).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(store.list()[0]!.grants).toEqual([]);
});

it("keeps private aliases indistinguishable and rejects agent-selected grants, mismatches, stale and expired decisions", async () => {
  let time = 1000;
  const a = new VaultRequests(store, async () => {}, undefined, () => time);
  const item = store.create("Demo", "generic", value);
  const other = store.create("Other", "generic", value);
  const start = (alias: string) => invoke(a, "vault_request_share", { alias });
  await expect(invoke(a, "vault_request_share", { alias: "Demo", duration: "session" })).rejects.toThrow();
  const unknown = await start("Missing");
  const known = await start("Demo");
  expect({ ...unknown, requestId: null }).toEqual({ ...known, requestId: null });
  const grant = { id: item.id, revision: item.updatedAt, requestId: known.requestId, duration: "session" };
  expect(() => a.share({ ...grant, id: other.id, revision: other.updatedAt })).toThrow();
  expect(() => a.share({ ...grant, duration: "always" })).toThrow();
  store.rotate(item.id, value + "-changed");
  expect(() => a.share(grant)).toThrow();
  a.decide(known.requestId, false);
  expect(await invoke(a, "vault_request_status", known)).toEqual({ state: "denied" });
  const once = await start("Other");
  a.share({ id: other.id, revision: other.updatedAt, requestId: once.requestId, duration: "once" });
  time += 300001;
  expect(await invoke(a, "vault_request_status", once)).toEqual({ state: "expired" });
  expect(await invoke(a, "vault_search", {})).toEqual([]);
});

it("queues share requests while locked without revealing existence and clears session grants on automatic lock", async () => {
  const verify = vi.fn(async () => "verified" as const);
  const guarded = new VaultStore(root, { platform: "darwin", verify });
  const item = store.create("Demo", "generic", value);
  const agent = new VaultRequests(guarded, async () => {});
  vi.useFakeTimers();
  try {
    const request = await invoke(agent, "vault_request_share", { alias: item.alias });
    expect(verify).not.toHaveBeenCalled();
    expect(await invoke(agent, "vault_request_status", request)).toMatchObject({ state: "pending", waitingFor: "unlock" });
    const choice = { id: item.id, revision: item.updatedAt, duration: "session", requestId: request.requestId };
    expect(() => agent.share(choice)).toThrow("vault-locked");
    await guarded.protection.unlock();
    agent.share(choice);
    expect(await invoke(agent, "vault_search", {})).toHaveLength(1);
    expect(await invoke(agent, "vault_search", {})).toHaveLength(1);
    vi.advanceTimersByTime(300001);
    expect(store.list()[0]!.grants).toEqual([]);
    await guarded.protection.unlock();
    expect(await invoke(agent, "vault_search", {})).toEqual([]);
    expect(await invoke(agent, "vault_request_status", request)).toEqual({ state: "locked" });
  } finally {
    agent.close();
    guarded.protection.close();
    vi.useRealTimers();
  }
});

it("binds a reviewed database operation to its stored target without disclosing it or accepting overrides", async () => {
  const item = store.create("Reports", "generic", {
    connection: { engine: "postgresql", database: "reports", host: "db.example.test", port: 5432, username: "reader" },
    password: value,
  }, { kind: "database", tags: [], scopes: [] });
  app = await startLocal({ mode: "vault-mcp", store, open: async () => {} });
  const agent = app.requests!;
  const api = await client(app.url);
  store.grant(item.id, agent.caller);
  const execute = vi.spyOn(store, "executeRemote").mockResolvedValue({ count: 4 });
  const args = { itemId: item.id, action: "db-nulls", table: "invoices", column: "due" };
  for (const extra of [{ host: "other" }, { localPlaintext: true }, { sql: "select 1" }, { column: "a b" },
    { table: "a.b" }, { table: "a;" }, { query: "bad" }, { password: value }]) {
    await expect(invoke(agent, "vault_request_access", { ...args, ...extra })).rejects.toThrow();
  }
  const pending = await invoke(agent, "vault_request_access", args);
  expect(Object.keys(pending).sort()).toEqual(["expiresAt", "expiresInSeconds", "requestId", "state", "waitingFor"]);
  const ticket = { requestId: pending.requestId };
  const { plan } = (await api("vault/review-action", ticket)).data;
  expect(plan).toMatchObject({ command: 'SELECT COUNT(*) AS total FROM "invoices" WHERE "due" IS NULL',
    host: "db.example.test", username: "reader", database: "reports" });
  await expect(invoke(agent, "vault_run_action", ticket)).rejects.toThrow();
  expect((await api("vault/approve", { ...ticket, localPlaintext: true })).status).toBe(400);
  expect(execute).not.toHaveBeenCalled();
  expect((await api("vault/approve", ticket)).status).toBe(200);
  await expect(invoke(agent, "vault_run_action", { ...ticket, table: "different" })).rejects.toThrow();
  const [a,b] = await Promise.allSettled([invoke(agent, "vault_run_action", ticket), invoke(agent, "vault_run_action", ticket)]);
  expect(a).toEqual({ status: "fulfilled", value: { count: 4 } });
  expect(b.status).toBe("rejected");
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0]?.[2].task).toEqual({ action: args.action, column: args.column, table: args.table });
  expect(store.activity()[0]).toMatchObject({ action: "success", detail: "Database · Count missing values in invoices.due" });
  for (const text of ["db.example.test", "reader", "reports"]) expect(JSON.stringify(store.activity())).not.toContain(text);
});

it("requires a local SSH host pin and rejects substitutions, stale approvals and cancelled actions", async () => {
  const fields = { connection: { host: "demo.test", port: 22, username: "example" }, password: value };
  const item = store.create("Server", "generic", fields, { kind: "ssh-login", tags: [], scopes: [] });
  const agent = new VaultRequests(store, async () => {});
  store.grant(item.id, agent.caller);
  const execute = vi.spyOn(store, "executeRemote").mockRejectedValue(new Error(value));
  const fingerprint = "SHA256:" + "A".repeat(43);
  const args = { itemId: item.id, action: "ssh-service", service: "worker" };
  for (const extra of [{ fingerprint }, { service: "-foo" }, { service: "x;id" }, { service: "x y" }, { command: "other" }]) {
    await expect(invoke(agent, "vault_request_access", { ...args, ...extra })).rejects.toThrow();
  }
  await expect(invoke(agent, "vault_request_access", { itemId: item.id, action: "db-check" })).rejects.toThrow();
  await expect(invoke(agent, "vault_request_save", { alias: "other", provider: "generic",
    prefill: { kind: "ssh-login", fingerprint } })).rejects.toThrow();
  const get = async () => {
    const { requestId } = await invoke(agent, "vault_request_access", args);
    expect(agent.reviewRemote(requestId).command).toBe("systemctl is-active -- worker.service");
    expect(() => agent.decide(requestId, true)).toThrow();
    agent.decide(requestId, true, { fingerprint });
    return { requestId };
  };
  const denied = await invoke(agent, "vault_request_access", args);
  agent.decide(denied.requestId, false);
  await expect(invoke(agent, "vault_run_action", { requestId: denied.requestId })).rejects.toThrow();
  const first = await get();
  store.rotate(item.id, fields, undefined, store.list()[0]!.updatedAt);
  await expect(invoke(agent, "vault_run_action", first)).rejects.toThrow();
  const cancelled = await get();
  await expect(agent.tools().find(t => t.name === "vault_run_action")!.run(cancelled, { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  const last = await get();
  const failure = await invoke(agent, "vault_run_action", last).catch(e => String(e));
  expect(failure).toContain("Action could not complete");
  expect(failure).not.toContain(value);
  await expect(invoke(agent, "vault_run_action", last)).rejects.toThrow();
  expect(execute).toHaveBeenCalledOnce();
  agent.close();
});

it("a locked window learns only when a waiting request expires", async () => {
  const guarded = new VaultStore(root, { platform: "win32", verify: async () => "verified" });
  app = await startLocal({ mode: "vault-mcp", store: guarded, open: async () => {} });
  const agent = app.requests!;
  const api = await client(app.url);
  expect(Object.keys((await api("vault")).data).sort()).toEqual(["manager", "protection"]);
  const { requestId, expiresAt } = await invoke(agent, "vault_request_share", { alias: "Private name" });
  await new Promise(resolve => setTimeout(resolve, 5));
  await invoke(agent, "vault_request_save", { alias: "Another name", provider: "generic", prefill: { kind: "api-key" } });
  const locked = (await api("vault")).data;
  expect(locked.waiting).toEqual({ count: 2, expiresAt });
  for (const text of ["Private name", "Another name", requestId, agent.caller, "share"]) expect(JSON.stringify(locked)).not.toContain(text);
  // Unlocking keeps the requests and the time they had left.
  await api("vault/unlock", {});
  expect((await api("vault")).data.requests[0]).toMatchObject({ id: requestId, expiresAt });
  // Locking withdraws them, so nothing is left to expire.
  await api("vault/lock", {});
  expect((await api("vault")).data.waiting).toBeUndefined();
});
