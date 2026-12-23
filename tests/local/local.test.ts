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
  expect((await api("vault/grant", {id: items[0].id,caller:"session-0123456789abcdef"})).status).toBe(400);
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

it("withdraws every permission when a second reader redeems the same link", async () => {
  const open = vi.fn(async (_url: string) => {});
  app = await startLocal({ mode: "vault-mcp", store, open });
  const agent = app.requests!;
  store.create("Shop", "generic", value);
  const command = { aliases: ["Shop"], program: "psql", path: "/usr/bin/psql", command: "psql" };
  const running = agent.run(command, new AbortController().signal);
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  const link = open.mock.calls[0]![0];
  const api = await client(link);
  const [req] = (await api("vault")).data.requests;
  expect((await api("vault/allow", { requestId: req.id, revision: req.updatedAt, scope: "session" })).status).toBe(200);
  expect(await running).toEqual({ secrets: [value] });
  expect((await openSession(link)).error).toBe("launch-reused");
  expect(agent.opened()).toEqual({});
  expect(await invoke(agent, "vault_request_status", { requestId: req.id })).toEqual({ state: "locked" });
  // The next command opens a new link and asks again.
  const stop = new AbortController();
  const again = agent.run(command, stop.signal);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect((await (await client(open.mock.calls[1]![0]))("vault")).data.requests).toHaveLength(1);
  stop.abort();
  expect(await again).toEqual({ error: "Stopped." });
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

it("lets the session use a key it asked for, and exposes only status to MCP", async () => {
  const open = vi.fn(async (_url:string) => {});
  app = await startLocal({mode:"vault-mcp",store,open});
  const r = app.requests!;
  const request = await invoke(r,"vault_request_save",{alias:"Search",provider:"brave-search"});
  expect(JSON.stringify(request)).not.toContain("launch");
  const api = await client(open.mock.calls[0]![0]);
  const id = request.requestId;
  expect((await api("vault")).data.requests[0].id).toBe(id);
  expect((await api("vault/create",{requestId:id,alias:"My search",provider:"brave-search",value})).status).toBe(200);
  expect(await invoke(r,"vault_request_status",{requestId:id})).toEqual({state:"saved"});
  const item = store.list()[0]!;
  expect(item.grants).toEqual([r.caller]);
  expect(r.opened()).toEqual({ [item.id]: "lock" });
  expect(await invoke(r,"vault_search",{query:"my"})).toEqual([{id:item.id,provider:"brave-search",alias:"My search",
    run: expect.stringContaining(` run --session ${r.caller} --env "NAME=My search" --`)}]);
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
      expect(session.opened()).toEqual({});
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

it("lets any session find a terminal save, but never its labels or a use", async () => {
  const { saveFromPrompt } = await import("../../src/vault/terminal.js");
  expect(await saveFromPrompt("demo", "brave-search", async () => value, store)).toBe("saved");
  const first = new VaultRequests(store, async () => {});
  const second = new VaultRequests(store, async () => {});
  const { id, updatedAt } = store.list()[0]!;
  store.updateDetails(id, { kind: "api-key", tags: ["local"], scopes: ["read:search"] }, updatedAt);
  for (const session of [first, second]) {
    expect(await invoke(session, "vault_search", {})).toEqual([{ id, alias: "demo", provider: "brave-search", run: expect.stringContaining(session.caller) }]);
    expect(session.opened()).toEqual({});
  }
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
  expect(Object.keys(locked).sort()).toEqual(["manager", "open", "protection"]);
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
  const pending = await invoke(agent, "vault_request_access", { itemId: item.id, query: "example" });
  agent.decide(pending.requestId, true);
  const second = new VaultStore(root, { platform: "win32" });
  second.lockAll();
  await expect(invoke(agent, "vault_run_action", { requestId: pending.requestId })).rejects.toThrow("Vault locked");
  await guarded.protection.unlock();
  await expect(invoke(agent, "vault_run_action", { requestId: pending.requestId })).rejects.toThrow("invalid-request");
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
    details:{kind:prefill.kind, tags:[], scopes:[]}, value:{connection,password:value}})).status).toBe(200);
  const item = store.list()[0]!;
  expect((await api("vault/connection",{id:item.id, revision:item.updatedAt})).data).toEqual({ok:true,connection});
  expect((await api("vault")).data.requests).toEqual([]);
  expect(await invoke(session,"vault_search",{})).toEqual([{id:item.id,alias:"Local",provider:"generic",run:expect.any(String)}]);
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

it("a locked window learns only when a waiting request expires", async () => {
  const guarded = new VaultStore(root, { platform: "win32", verify: async () => "verified" });
  app = await startLocal({ mode: "vault-mcp", store: guarded, open: async () => {} });
  const agent = app.requests!;
  const api = await client(app.url);
  expect(Object.keys((await api("vault")).data).sort()).toEqual(["manager", "open", "protection"]);
  const { requestId, expiresAt } = await invoke(agent, "vault_request_program", { alias: "Private name", program: "node" });
  await new Promise(resolve => setTimeout(resolve, 5));
  await invoke(agent, "vault_request_save", { alias: "Another name", provider: "generic", prefill: { kind: "api-key" } });
  const locked = (await api("vault")).data;
  expect(locked).toMatchObject({ waiting: { count: 2, expiresAt }, open: 0 });
  for (const text of ["Private name", "Another name", requestId, agent.caller, "node"]) expect(JSON.stringify(locked)).not.toContain(text);
  // Unlocking keeps the requests and the time they had left.
  await api("vault/unlock", {});
  expect((await api("vault")).data.requests[0]).toMatchObject({ id: requestId, expiresAt });
  // Locking withdraws them, so nothing is left to expire.
  await api("vault/lock", {});
  expect((await api("vault")).data.waiting).toBeUndefined();
});
