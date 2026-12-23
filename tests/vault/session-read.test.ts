import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editVault, VaultRequests } from "../../src/vault/requests.js";
import { VaultStore } from "../../src/vault/store.js";

type Row = Record<string, any>;
const details = { kind: "api-key", tags: [], scopes: [] };
const api = { url: "https://api.example.test/v1", auth: "bearer" };
let root: string, store: VaultStore, agent: VaultRequests, id: string;
const send = vi.fn<typeof fetch>();
const launch = vi.fn(async () => {});
const values = new Map<string, string>();
const options = { platform: "win32" as const, verify: async () => "verified" as const };
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ac-vault-read-"));
  values.clear(); launch.mockClear(); send.mockReset();
  send.mockImplementation(async () => new Response("ok"));
  const exec = (_bin: string, args: string[], opts: { input?: string }) => {
    const slot = args.at(-1)!;
    if (args[0] === "store") values.set(slot, opts.input!);
    return { status: 0, stdout: args[0] === "lookup" ? values.get(slot)! : "", stderr: "" };
  };
  // The Linux backend is easy to replace. Locking is tested with its own policy.
  store = new VaultStore(root, { platform: "linux", exec });
  id = store.create("Service", "generic", "synthetic-key", details, api).id;
  store.grant(id, "session-0000000000000000");
  agent = new VaultRequests(store, launch, send);
  store.grant(id, agent.caller);
});
afterEach(() => { agent.close(); rmSync(root, { recursive: true, force: true }); });
const call = async (name: string, args: Row, by = agent) => await by.tools().find(tool => tool.name === name)!.run(args) as Row;
const ask = (path = "/items", extra: Row = {}, by = agent) => call("vault_request_api", { itemId: id, url: api.url + path, ...extra }, by);
async function allow() {
  const { requestId } = await ask();
  agent.decide(requestId, true, { scope: "session" });
  await call("vault_run_action", { requestId });
  launch.mockClear();
}

it("runs later GET requests with the same key and address without another review", async () => {
  await allow();
  const next = await ask("/other?page=2");
  expect(next).toMatchObject({ state: "approved", allowedBy: "session" });
  expect(launch).not.toHaveBeenCalled();
  expect(agent.pending()).toEqual([]);
  expect(await call("vault_run_action", { requestId: next.requestId })).toMatchObject({ status: 200, body: "ok" });
  await expect(call("vault_run_action", { requestId: next.requestId })).rejects.toThrow();
  expect(await call("vault_request_status", { requestId: next.requestId })).toEqual({ state: "used" });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![1]).toMatchObject({ method: "GET", redirect: "manual" });
});

it("still asks for everything else", async () => {
  await allow();
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
    const request = await ask("/items", { method });
    expect(request.state).toBe("pending");
    agent.decide(request.requestId, false);
  }
  await expect(ask("0/items")).rejects.toThrow("Request not accepted");
  await expect(call("vault_request_api", { itemId: id, url: "https://evil.test/v1" })).rejects.toThrow("Request not accepted");
  const other = store.create("Other", "generic", "another-key", details, api);
  store.grant(other.id, agent.caller);
  expect((await call("vault_request_api", { itemId: other.id, url: api.url })).state).toBe("pending");
  const second = new VaultRequests(store, async () => {}, send);
  store.grant(id, second.caller);
  expect((await ask("/items", {}, second)).state).toBe("pending");
  second.close();
});

it("offers the session only for a GET whose alias is shared for the session", async () => {
  const get = await ask();
  expect(agent.pending()[0]).toMatchObject({ sessionScope: api.url });
  agent.decide(get.requestId, true);
  expect((await ask()).state).toBe("pending"); // Allow once stays once.
  const post = await ask("/items", { method: "POST" });
  expect(agent.pending().find(r => r.id === post.requestId)).not.toHaveProperty("sessionScope", api.url);
  expect(() => agent.decide(post.requestId, true, { scope: "session" })).toThrow("invalid-request");
  expect(() => agent.decide(post.requestId, true, { scope: "forever" })).toThrow("invalid-request");

  store.create("Once", "generic", "another-key", details, api);
  const share = await call("vault_request_share", { alias: "Once" });
  const pending = agent.pending().find(r => r.id === share.requestId)! as Row;
  agent.share({ requestId: share.requestId, id: pending.itemId, revision: pending.updatedAt, duration: "once" });
  const { itemId } = await call("vault_request_status", { requestId: share.requestId });
  const single = await call("vault_request_api", { itemId, url: api.url });
  expect(() => agent.decide(single.requestId, true, { scope: "session" })).toThrow("invalid-request");
});

it.each<[string, () => void]>([
  ["a changed address", () => store.updateDetails(id, details, store.list()[0]!.updatedAt, { url: "https://api.example.test", auth: "bearer" })],
  ["a changed sending method", () => store.updateDetails(id, details, store.list()[0]!.updatedAt, { ...api, auth: "query", name: "key" })],
  ["a replaced key", () => store.rotate(id, "replacement-key")],
  ["stopping it", () => { editVault(store, agent, "stop-reads", { id }); }],
])("ends with %s, also for a request already allowed", async (_name, change) => {
  await allow();
  const waiting = await ask();
  expect(agent.reads()).toEqual([id]);
  change();
  expect(agent.reads()).toEqual([]);
  await expect(call("vault_run_action", { requestId: waiting.requestId })).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect((await ask()).state).toBe("pending");
});

it("ends when the alias is revoked, even if it is shared again", async () => {
  await allow();
  store.revoke(id, agent.caller);
  await expect(ask()).rejects.toThrow();
  store.grant(id, agent.caller);
  expect((await ask()).state).toBe("pending");
});

it("ends when the key is deleted", async () => {
  await allow();
  store.delete(id);
  expect(agent.reads()).toEqual([]);
  await expect(ask()).rejects.toThrow();
});

it("ends when Vault locks", async () => {
  const guarded = new VaultStore(root, options);
  await guarded.protection.unlock();
  const locked = new VaultRequests(guarded, async () => {}, send);
  guarded.grant(id, locked.caller);
  const { requestId } = await ask("/items", {}, locked);
  locked.decide(requestId, true, { scope: "session" });
  const waiting = await ask("/items", {}, locked);
  expect(waiting.state).toBe("approved");
  guarded.lockAll();
  await guarded.protection.unlock();
  expect(await call("vault_request_status", { requestId: waiting.requestId }, locked)).toEqual({ state: "locked" });
  guarded.grant(id, locked.caller);
  expect(locked.reads()).toEqual([]);
  expect((await ask("/items", {}, locked)).state).toBe("pending");
  locked.close();
  guarded.protection.close();
});

it("records each session GET apart from reviewed ones", async () => {
  await allow();
  const next = await ask("/other?email=private");
  await call("vault_run_action", { requestId: next.requestId });
  send.mockRejectedValueOnce(new Error("offline"));
  await call("vault_run_action", { requestId: (await ask()).requestId }).catch(() => {});
  editVault(store, agent, "stop-reads", { id });
  expect(store.activity().slice(0, 5).map(({ action, detail, via }) => [action, detail, via])).toEqual([
    ["revoked", "GET under api.example.test/v1", "session"],
    ["failed", "GET api.example.test/v1/items · provider error", "session"],
    ["success", "GET api.example.test/v1/other?… · HTTP 200", "session"],
    ["success", "GET api.example.test/v1/items · HTTP 200", undefined],
    ["approved", "GET under api.example.test/v1", "session"],
  ]);
  expect(JSON.stringify(store.activity())).not.toContain("private");
});

it("does not run out of requests during long reading", async () => {
  await allow();
  for (let i = 0; i < 120; i++) await call("vault_run_action", { requestId: (await ask("/" + i)).requestId });
  expect(send).toHaveBeenCalledTimes(121);
});
