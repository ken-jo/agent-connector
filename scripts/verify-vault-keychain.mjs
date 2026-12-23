// Run with node --import tsx. The native backend is real, the authentication
// callback and the search service are local fixtures. Pass --device to request
// one real unlock that also covers the first display. Never use a login keychain.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultStore } from "../src/vault/store.ts";
import { VaultRequests } from "../src/vault/requests.ts";
import { startLocalHttp } from "../src/local/http.ts";
import { authenticateDevice } from "../src/vault/device-auth.ts";
import { saveFromPrompt } from "../src/vault/terminal.ts";

if (process.platform !== "darwin") throw new Error("Requires a macOS test account");
const dir = mkdtempSync(join(tmpdir(), "vault-keychain-"));
const keychainPath = join(dir, "fixture.keychain-db");
const run = (...args) => execFileSync("/usr/bin/security", [...args, keychainPath], {
  stdio: "ignore", timeout: 10000,
});
const open = () => new VaultStore(dir, { keychainPath, verify: async () => "verified" });
let created = false;
try {
  run("create-keychain", "-p", "throwaway-fixture");
  created = true;
  run("unlock-keychain", "-p", "throwaway-fixture");
  const key = randomUUID();
  const owner = open();
  assert.equal(await saveFromPrompt("sample", "brave-search", async () => key, owner), "saved");
  const [item] = owner.list();
  const messages = [];
  let used = 0;
  for (let index = 0; index < 2; index++) {
    const store = open();
    const session = new VaultRequests(store, async () => {}, async (url, init) => {
      assert.equal(url, "https://api.search.brave.com/res/v1/web/search");
      assert(new Headers(init.headers).get("X-Subscription-Token") === key);
      used++;
      return Response.json({ web: { results: [{ title: "Example", url: "https://example.org/" }] } });
    });
    const call = async (name, args = {}) => {
      const result = await session.tools().find(t => t.name === name).run(args);
      messages.push(result);
      return result;
    };
    await assert.rejects(call("vault_search"), /locked/);
    await store.protection.unlock();
    const [{ run: prefix, ...found }] = await call("vault_search");
    assert.deepEqual(found, { id: item.id, alias: "sample", provider: "brave-search" });
    assert(prefix.includes(session.caller));
    const { requestId } = await call("vault_request_access", { itemId: item.id, query: "test" });
    session.decide(requestId, true);
    assert.equal((await call("vault_run_action", { requestId })).results[0].title, "Example");
    await assert.rejects(call("vault_run_action", { requestId }), /invalid-request/);
    const command = { aliases: ["sample"], program: "example", path: "/usr/bin/example", command: "example" };
    const running = session.run(command, new AbortController().signal);
    while (!session.pending().length) await new Promise(resolve => setTimeout(resolve, 20));
    const [first] = session.pending();
    session.open({ requestId: first.id, revision: first.updatedAt, scope: "session" });
    assert((await running).secrets[0] === key);
    // Allowed for the session, so this key alone outlasts the automatic lock.
    store.protection.invalidate();
    assert((await session.run(command, new AbortController().signal)).secrets[0] === key);
    session.close();
    store.protection.close();
    assert.deepEqual(owner.list()[0].grants, []);
  }
  assert.equal(used, 2);
  const replacement = randomUUID();
  owner.rotate(item.id, replacement);
  assert(owner.withSecret(item.id, value => value === replacement));
  const visible = JSON.stringify([messages, owner.activity(), owner.list()]) +
    readFileSync(join(dir, "vault", "index.json"), "utf8") +
    readFileSync(join(dir, "vault", "secrets", "agent-vault.index.json"), "utf8");
  assert(!visible.includes(key) && !visible.includes(replacement));
  owner.delete(item.id);
  assert.deepEqual(owner.list(), []);
  owner.protection.close();
  console.log("PASS disposable macOS Keychain, two independent MCP sessions, a command across the automatic lock, rotation, deletion, no fixture values in outputs or indexes");

  const device = process.argv.includes("--device");
  let prompts = 0;
  const authStore = new VaultStore(dir, { keychainPath, verify: async (...args) => {
    if (++prompts > 1) return "unavailable";
    return device ? authenticateDevice(...args) : "verified";
  } });
  const local = await startLocalHttp({ mode: "vault-mcp", store: authStore, open: async () => {} });
  const auth = local.requests;
  const { origin, hash } = new URL(local.url);
  const { token } = await (await fetch(origin + "/api/launch", { method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: new URLSearchParams(hash.slice(1)).get("launch"), page: "0".repeat(64) }) })).json();
  const post = async (verb, body) => {
    const response = await fetch(origin + "/api/vault/" + verb, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json",
        "X-AC-Local": token },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, verb);
    return response.json();
  };
  try {
    const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // RFC 6238 Appendix B
    if (device) console.log("Approve the Vault unlock on this Mac.");
    const { firstDisplay } = await post("unlock", {});
    assert(firstDisplay?.token);
    const account = authStore.create("Example", "totp", seed);
    const runTool = (name, args) => auth.tools().find(tool => tool.name === name).run(args);
    const request = await runTool("vault_request_authentication", { itemId: account.id });
    const view = await post("show-code", { requestId: request.requestId, unlockToken: firstDisplay.token });
    assert.equal(prompts, 1);
    assert(/^\d{6}$/.test(view.code));
    const status = await runTool("vault_request_status", { requestId: request.requestId });
    assert.deepEqual(status, { state: "shown" });
    assert(!JSON.stringify([request, status]).includes(seed));
    assert(!JSON.stringify([request, status]).includes(firstDisplay.token));
    assert(!readFileSync(join(dir, "vault", "index.json"), "utf8").includes(seed));
    authStore.hideCode(view.token);
    assert.throws(() => authStore.refreshCode(view.token));
    authStore.delete(account.id);
    console.log("PASS single unlock, private TOTP display and status-only MCP response. Device verification", device ? "native" : "simulated");
    const connection = { host: "fixture.example.test", port: 2222, username: "fixture-user" };
    const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\n" + "Z".repeat(3600) + "\n-----END OPENSSH PRIVATE KEY-----\n";
    for (const [kind, profile] of [
      ["ssh-login", connection], ["ssh-key", connection],
      ["account", { url: "https://example.test/login", username: connection.username }],
      ["database", { ...connection, engine: "postgresql", database: "example" }],
    ]) {
      const alias = "Test " + kind;
      const { requestId } = await runTool("vault_request_save", { alias, provider: "generic", prefill: { kind, ...profile } });
      const secret = randomUUID();
      const record = { connection: profile, ...(kind === "ssh-key" ? { privateKey, passphrase: secret } : { password: secret }) };
      const details = { kind, tags: ["example"], scopes: [] };
      await post("create", { requestId, provider: "generic", alias, value: record, details });
      const [saved] = authStore.list();
      const query = await runTool("vault_search", {});
      assert.deepEqual(query.map(({ run, ...row }) => row), [{ alias, id: saved.id, provider: "generic" }]);
      // Saving for the session lets it run programs with the credential.
      const { secrets } = await auth.run({ aliases: [alias], program: "example", path: "/usr/bin/example", command: "example" }, new AbortController().signal);
      assert(secrets[0] === (kind === "ssh-key" ? privateKey : secret));
      assert.deepEqual(await runTool("vault_request_status", { requestId }), { state: "saved" });
      const projection = await post("connection", { id: saved.id, revision: saved.updatedAt });
      assert.deepEqual(projection, { ok: true, connection: profile });
      const publicData = JSON.stringify([query, authStore.activity(), authStore.list()]) +
        readFileSync(join(dir, "vault", "index.json"), "utf8");
      for (const v of [secret, profile.username, profile.host || profile.url, "PRIVATE KEY"]) assert(!publicData.includes(v));
      authStore.delete(saved.id);
    }
    assert.equal(Object.keys(JSON.parse(readFileSync(join(dir, "vault", "secrets", "agent-vault.index.json"), "utf8")).entries).length, 0);
    console.log("PASS four credential profiles, multi-part SSH fixture, private connection review, commands, metadata isolation and deletion");
  } finally {
    local.close();
    authStore.protection.close();
  }
} finally {
  if (created) run("delete-keychain");
  rmSync(dir, { recursive: true, force: true });
}
