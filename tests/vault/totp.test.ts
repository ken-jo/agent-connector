import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { currentCode, normalizeSetup } from "../../src/vault/totp.js";
import { VaultStore } from "../../src/vault/store.js";
import { startLocalHttp } from "../../src/local/http.js";
import { openSession } from "../local/launch.js";
import type { DeviceCheck } from "../../src/vault/device-auth.js";

// The simulated macOS keychain below replaces execution. Simulate the matching
// availability probe too, even when this test runs on a Linux or Windows host.
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: import("node:fs").PathLike) =>
    path === "/usr/bin/security" || fs.existsSync(path) };
});

// Public RFC 6238 Appendix B fixtures. No device prompt or service traffic.
const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const uri = "otpauth://totp/Example:demo?secret=" + key + "&issuer=Example";
it.each([
  [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
  [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"],
] as const)("matches standard 6 and 8 digit codes at %i", (time, expected) => {
  expect(currentCode(uri + "&digits=8", time * 1000).code).toBe(expected);
  expect(currentCode(key.toLowerCase(), time * 1000).code).toBe(expected.slice(-6));
});
it("accepts grouped keys, validates parameters and strips the issuer and label", () => {
  expect(normalizeSetup(key.match(/.{4}/g)!.join(" "), "demo")).toBe(normalizeSetup(uri, "demo"));
  expect(normalizeSetup(uri, "demo")).not.toContain("Example");
  expect(currentCode(uri + "&period=60", 59000).expiresAt).toBe(60000);
  expect(() => normalizeSetup(uri, key)).toThrow("invalid-authenticator");
});
it.each([
  ["SHA256", key + "GEZDGNBVGY3TQOJQGEZA", "46119246"],
  ["SHA512", key.repeat(3) + "GEZDGNA", "90693936"],
])("supports the RFC 6238 %s vector", (algorithm, secret, expected) => {
  const setup = normalizeSetup(uri.replace(key, secret!) + "&digits=8&algorithm=" + algorithm, "fixture");
  expect(currentCode(setup, 59000).code).toBe(expected);
});
it.each(["123456", "not-base32!", uri + "&digits=5", uri + "&period=0", uri + "&algorithm=md5",
  uri + "&secret=" + key, uri.replace("totp", "hotp"), "https://example.org/", uri + "&counter=1"])(
  "rejects unsupported setup %#", input => expect(() => normalizeSetup(input, "demo")).toThrow("invalid-authenticator"));

let root: string;
let store: VaultStore;
let session: Awaited<ReturnType<typeof openSession>>;
let server: Awaited<ReturnType<typeof startLocalHttp>>;
const verify = vi.fn<DeviceCheck>();
const lookup = vi.fn();
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vault-auth-test-"));
  const values = new Map<string,string>();
  lookup.mockClear();
  verify.mockReset().mockResolvedValue("verified");
  store = new VaultStore(root, { platform: "darwin", verify, exec: (_bin, args, opts) => {
    if (args[0] === "-i") {
      const parts = opts.input!.split(" ");
      values.set(parts[2]!, parts[8]!);
    } else if (args[0] === "find-generic-password") {
      lookup();
      return { status: 0, stdout: "", stderr: "password: 0x" + values.get(args[2]!) };
    } else if (args[0] === "delete-generic-password") values.delete(args[2]!);
    return { status: 0, stderr: "", stdout: "" };
  } });
  server = await startLocalHttp({ mode: "vault-mcp", store, open: async () => {} });
  session = await openSession(server.url);
  await store.protection.unlock();
});
afterEach(() => {
  server.close();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
async function post(verb: string, body: object) {
  const { origin, token } = session;
  const res = await fetch(origin + "/api/vault/" + verb, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, "X-AC-Local": token! },
    body: JSON.stringify(body) });
  expect(res.headers.get("cache-control")).toBe("no-store");
  const text = await res.text();
  expect(text).not.toContain(key);
  return JSON.parse(text);
}
async function call(name: string, args = {}) {
  return server.requests!.tools().find(tool => tool.name === name)!.run(args) as Promise<any>;
}
async function request() {
  const item = store.create("Work", "totp", uri);
  await expect(call("vault_request_authentication", { itemId: item.id })).rejects.toThrow();
  store.grant(item.id, server.requests!.caller);
  const { requestId } = await call("vault_request_authentication", { itemId: item.id });
  return { requestId, id: item.id };
}
it("requires user verification and only reports display status on MCP", async () => {
  const { requestId, id } = await request();
  expect(verify).toHaveBeenCalledTimes(1);
  expect(await post("approve", { requestId })).toEqual({ error: "invalid-request" });
  await expect(call("vault_run_action", { requestId })).rejects.toThrow();
  await expect(call("vault_request_access", { itemId: id, query: "test" })).rejects.toThrow();
  expect(() => store.withSecret(id, String)).toThrow();
  const before = store.protection.status().expiresAt;
  const view = await post("show-code", { requestId });
  expect(view.code).toMatch(/^\d{6}$/);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(verify).toHaveBeenLastCalledWith(expect.any(AbortSignal), "confirm", "Work");
  expect(store.protection.status().expiresAt).toBe(before);
  expect(await call("vault_request_status", { requestId })).toEqual({ state: "shown" });
  expect(await post("show-code", { requestId })).toEqual({ error: "invalid-request" });
  expect(await call("vault_search")).toEqual([{ id, provider: "totp", alias: "Work" }]);
  expect(store.activity()[0]?.action).toBe("code-shown");
  const index = readFileSync(join(root, "vault", "index.json"), "utf8");
  expect(index).not.toContain(key);
  expect(index).not.toContain(view.token);
  expect(index).not.toContain("Example");
  expect(index).not.toContain('"code":');
  store.revoke(id, server.requests!.caller);
  expect(await post("refresh-code", { token: view.token })).toEqual({ error: "access-changed" });
});
it("invalidates private displays on close, lock, timeout and replacement", async () => {
  const item = store.create("Work", "totp", key);
  const show = () => post("show-code", { id: item.id, revision: item.updatedAt });
  const a = await show();
  await post("hide-code", { token: a.token });
  expect(() => store.refreshCode(a.token)).toThrow("display-expired");
  const b = await show();
  const now = vi.spyOn(Date, "now").mockReturnValue(b.expiresAt + 1);
  expect(store.refreshCode(b.token).expiresAt).toBeGreaterThan(b.expiresAt);
  now.mockReturnValue(b.until);
  expect(() => store.refreshCode(b.token)).toThrow("display-expired");
  now.mockRestore();
  const c = await show();
  store.lockAll();
  await store.protection.unlock();
  expect(() => store.refreshCode(c.token)).toThrow("display-expired");
  const d = await show();
  store.rotate(item.id, key);
  expect(() => store.refreshCode(d.token)).toThrow("access-changed");
});
it("does not access the seed after cancellation or denial", async () => {
  const { requestId } = await request();
  verify.mockResolvedValueOnce("cancelled");
  expect(await post("show-code", { requestId })).toEqual({ error: "verification-cancelled" });
  expect(await post("deny", { requestId })).toEqual({ ok: true });
  expect(await call("vault_request_status", { requestId })).toEqual({ state: "denied" });
  expect(await post("show-code", { requestId })).toEqual({ error: "invalid-request" });
  expect(lookup).not.toHaveBeenCalled();
});
it("rejects a grant revoked while the device challenge is pending", async () => {
  const { id, requestId } = await request();
  verify.mockImplementationOnce(async () => {
    store.revoke(id, server.requests!.caller);
    return "verified";
  });
  expect(await post("show-code", { requestId })).toEqual({ error: "access-changed" });
  expect(lookup).not.toHaveBeenCalled();
});

it("keeps authentication bound to its requesting session and five-minute window", async () => {
  const { requestId } = await request();
  const other = await startLocalHttp({ mode: "vault-mcp", store, open: async () => {} });
  try {
    await expect(other.requests!.showAuthentication(requestId, new AbortController().signal)).rejects.toThrow("invalid-request");
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
    expect(await post("show-code", { requestId })).toEqual({ error: "vault-locked" });
    now.mockRestore();
    await store.protection.unlock();
    expect(await post("show-code", { requestId })).toEqual({ error: "invalid-request" });
    expect(lookup).not.toHaveBeenCalled();
  } finally { other.close(); }
});

async function privateUnlock() {
  store.lockAll();
  verify.mockClear();
  const { firstDisplay, protection } = await post("unlock", {});
  expect(firstDisplay.token).toEqual(expect.any(String));
  expect(firstDisplay.until).toBeLessThanOrEqual(Date.now() + 60_000);
  expect(firstDisplay.until).toBeLessThanOrEqual(protection.expiresAt);
  expect(verify).toHaveBeenCalledTimes(1);
  return firstDisplay;
}

it("uses one UI unlock for one reviewed MCP display without extending the deadline", async () => {
  const first = await privateUnlock();
  const { id, requestId } = await request();
  const before = store.protection.status().expiresAt;
  expect((await post("unlock", {})).firstDisplay).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  const view = await post("show-code", { requestId, unlockToken: first.token });
  expect(view.code).toMatch(/^\d{6}$/);
  expect(verify).toHaveBeenCalledTimes(1);
  expect(store.protection.status().expiresAt).toBe(before);
  expect(await call("vault_request_status", { requestId })).toEqual({ state: "shown" });
  expect(JSON.stringify([store.protection.status(), store.activity(), await call("vault_search")])).not.toContain(first.token);
  expect(readFileSync(join(root, "vault", "index.json"), "utf8")).not.toContain(first.token);
  await post("hide-code", { token: view.token });
  const revision = store.list().find(item => item.id === id)!.updatedAt;
  await post("show-code", { id, revision, unlockToken: first.token });
  expect(verify).toHaveBeenCalledTimes(2);
  expect(verify).toHaveBeenLastCalledWith(expect.any(AbortSignal), "confirm", "Work");
});

it.each(["expired", "relocked", "other-tab"] as const)("asks again for a %s unlock and honors cancellation", async reason => {
  const account = store.create("Work", "totp", key);
  const first = await privateUnlock();
  if (reason === "expired") vi.spyOn(Date, "now").mockReturnValue(first.until);
  if (reason === "relocked") { store.lockAll(); await post("unlock", {}); }
  verify.mockClear().mockResolvedValueOnce("cancelled");
  const unlockToken = reason === "other-tab" ? undefined : first.token;
  expect(await post("show-code", { id: account.id, revision: account.updatedAt, unlockToken }))
    .toEqual({ error: "verification-cancelled" });
  expect(verify).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), "confirm", "Work");
  expect(lookup).not.toHaveBeenCalled();
});

it("does not spend a recent unlock on a revoked request, and needs approval before reading", async () => {
  const first = await privateUnlock();
  const { id, requestId } = await request();
  store.revoke(id, server.requests!.caller);
  expect(await post("show-code", { requestId, unlockToken: first.token })).toEqual({ error: "access-changed" });
  expect(lookup).not.toHaveBeenCalled();
  const view = await post("show-code", { id, revision: store.list()[0]!.updatedAt, unlockToken: first.token });
  expect(view.code).toMatch(/^\d{6}$/);
  expect(verify).toHaveBeenCalledTimes(1);
});
