import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { VaultRequests } from "../../src/vault/requests.js";
import { VaultStore } from "../../src/vault/store.js";

type Row = Record<string, any>;
let root: string, store: VaultStore, agent: VaultRequests, clock: number;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-vault-status-"));
  const values = new Map<string, string>();
  const exec = (_bin: string, args: string[], opts: { input?: string }) => {
    const id = args.at(-1)!;
    if (args[0] === "store") values.set(id, opts.input!);
    return { status: 0, stdout: args[0] === "lookup" ? values.get(id)! : "", stderr: "" };
  };
  new VaultStore(root, { platform: "linux", exec }).create("Example", "generic", "synthetic", undefined, { url: "https://api.example.test", auth: "bearer" });
  store = new VaultStore(root, { platform: "win32", verify: async () => "verified" });
  clock = Date.now();
  agent = new VaultRequests(store, async () => {}, undefined, () => clock);
});
afterEach(() => { agent.close(); store.protection.close(); rmSync(root, { recursive: true, force: true }); });
const call = async (name: string, args: Row) => await agent.tools().find(tool => tool.name === name)!.run(args) as Row;
const status = (requestId: string) => call("vault_request_status", { requestId });

it("tells the model what a request waits for and for how long", async () => {
  const request = await call("vault_request_share", { alias: "Example" });
  expect(request).toEqual({ requestId: expect.any(String), state: "pending", waitingFor: "unlock",
    expiresAt: clock + 300_000, expiresInSeconds: 300 });
  // The locked screen counts down to the same moment.
  expect(agent.waiting()).toEqual({ count: 1, expiresAt: request.expiresAt });
  clock += 60_500;
  await store.protection.unlock();
  expect(await status(request.requestId)).toEqual({ state: "pending", waitingFor: "review", expiresAt: request.expiresAt, expiresInSeconds: 239 });

  const [pending] = agent.pending() as Row[];
  agent.share({ requestId: pending!.id, id: pending!.itemId, revision: pending!.updatedAt, duration: "once" });
  expect(await status(request.requestId)).toMatchObject({ state: "shared", itemId: request.requestId, expiresInSeconds: 239 });
  const access = await call("vault_request_api", { itemId: request.requestId, url: "https://api.example.test/a" });
  // The follow-up keeps the original deadline.
  expect(access).toMatchObject({ waitingFor: "review", expiresAt: request.expiresAt, expiresInSeconds: 239 });
  agent.decide(access.requestId, true);
  expect(await status(access.requestId)).toEqual({ state: "approved", expiresAt: request.expiresAt, expiresInSeconds: 239 });
});

it("distinguishes denied, expired and locked requests", async () => {
  await store.protection.unlock();
  const [denied, expired] = [await call("vault_request_share", { alias: "a" }), await call("vault_request_share", { alias: "b" })];
  agent.decide(denied!.requestId, false);
  clock += 299_000;
  const locked = await call("vault_request_share", { alias: "c" });
  clock += 1_000;
  expect(await status(denied!.requestId)).toEqual({ state: "denied" });
  expect(await status(expired!.requestId)).toEqual({ state: "expired" });
  store.lockAll();
  expect(await status(locked.requestId)).toEqual({ state: "locked" });
  expect(await status(denied!.requestId)).toEqual({ state: "denied" });
  expect(await status(expired!.requestId)).toEqual({ state: "expired" });
  await store.protection.unlock();
  expect(await status(locked.requestId)).toEqual({ state: "locked" });
  await expect(call("vault_run_action", { requestId: locked.requestId })).rejects.toThrow();
  await expect(status("unknown")).rejects.toThrow("Request not found");
});

it("does not call a lasting session share expired", async () => {
  await store.protection.unlock();
  const request = await call("vault_request_share", { alias: "Example" });
  const [pending] = agent.pending() as Row[];
  agent.share({ requestId: pending!.id, id: pending!.itemId, revision: pending!.updatedAt, duration: "session" });
  clock += 300_000;
  const shared = await status(request.requestId);
  expect(shared).toMatchObject({ state: "shared", duration: "session" });
  expect(shared).not.toHaveProperty("expiresAt");
});

it("warns when the automatic lock comes before the request expires", async () => {
  store.lockAll();
  await store.protection.unlock();
  clock += 120_000;
  const request = await call("vault_request_share", { alias: "Example" });
  expect(request.expiresInSeconds).toBe(300);
  expect(request.locksInSeconds).toBeGreaterThan(170);
  expect(request.locksInSeconds).toBeLessThanOrEqual(180);
});
