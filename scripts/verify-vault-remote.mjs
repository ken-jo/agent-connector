// node --import tsx scripts/verify-vault-remote.mjs
// Disposable loopback servers. No real accounts, remote targets or OS prompts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import ssh2 from "ssh2";
import { VaultStore } from "../src/vault/store.ts";
import { startLocalHttp } from "../src/local/http.ts";

const { chromium } = createRequire(new URL("../site/package.json", import.meta.url))("playwright-core");
const dir = mkdtempSync(join(tmpdir(), "vault-actions-"));
const host = "127.0.0.1";
const keychainPath = join(dir, "fixture.keychain-db");
const password = randomUUID(), passphrase = randomUUID(), adminSecret = randomUUID();
const hostKey = ssh2.utils.generateKeyPairSync("ed25519");
const userKey = ssh2.utils.generateKeyPairSync("ed25519", { passphrase, cipher: "aes256-ctr" });
const allowed = ssh2.utils.parseKey(userKey.public);
const fingerprint = "SHA256:" + createHash("sha256").update(ssh2.utils.parseKey(hostKey.public).getPublicSSH()).digest("base64").slice(0, 43);
const accepted = [];
let connections = 0;
const server = new ssh2.Server({ hostKeys: [hostKey.private] }, client => {
  connections++;
  client.on("error", () => {});
  client.on("authentication", ctx => {
    if (ctx.username === "demo" && (ctx.method === "password" && ctx.password === password ||
      ctx.method === "publickey" && ctx.key.data.equals(allowed.getPublicSSH()) &&
      (!ctx.signature || allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true))) {
      if (ctx.method === "password" || ctx.signature) accepted.push(ctx.method);
      ctx.accept();
    } else ctx.reject();
  });
  client.on("ready", () => client.on("session", accept => {
    accept().on("exec", (open, reject, info) => {
      if (info.command !== "LC_ALL=C df -Pk /") return reject();
      const channel = open();
      channel.write(execFileSync("/bin/df", ["-Pk", "/"], { env: { LC_ALL: "C" } }));
      channel.exit(0);
      channel.end();
    });
  }));
});
const run = (name, args, input) => execFileSync(name, args, {
  input, timeout: 30000, stdio: ["pipe","ignore","ignore"], cwd: dir,
  env: { HOME: dir, PATH: process.env.PATH, LANG: "C" },
});
const security = (...args) => run("/usr/bin/security", [...args, keychainPath]);
let keychain, pg, browser, app, admin;
const root = join(dir, "db");
let stage = "start";
try {
  if (process.platform !== "darwin") throw Error("Requires macOS");
  security("create-keychain", "-p", "disposable-test");
  keychain = true;
  security("unlock-keychain", "-p", "disposable-test");
  const store = new VaultStore(dir, { keychainPath, verify: async () => "verified" });
  stage = "loopback SSH";
  server.listen(0, host);
  await once(server, "listening");
  const ssh = { host, username: "demo", port: server.address().port };
  stage = "initdb";
  const probe = createServer().listen(0, host);
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  const pwfile = join(dir, "init-password");
  writeFileSync(pwfile, adminSecret + "\n", { mode: 0o600 });
  run("initdb", ["-D", root, "-U", "fixtureadmin", "--auth=scram-sha-256", "--pwfile=" + pwfile, "--no-sync", "--no-locale", "-E", "UTF8"]);
  rmSync(pwfile);
  stage = "start PostgreSQL";
  run("pg_ctl", ["-D", root, "-l", join(dir,"server.log"), "-o", "-h 127.0.0.1 -p " + port + " -k " + dir, "-w", "start"]);
  pg = true;
  stage = "fixture data";
  admin = postgres({ host, port, user: "fixtureadmin", database: "postgres", password: adminSecret, ssl: false, debug: false, max: 1 });
  await admin.unsafe("CREATE ROLE fixture_reader LOGIN PASSWORD '" + password + "'");
  await admin.unsafe("CREATE TABLE sample (n integer)");
  await admin.unsafe("INSERT INTO sample VALUES (1), (2), (NULL)");
  await admin.unsafe("GRANT SELECT ON sample TO fixture_reader");
  await admin.end();
  admin = null;
  const database = { host, port, engine: "postgresql", database: "postgres", username: "fixture_reader" };
  const add = (alias, kind, value) => store.create(alias, "generic", value, { kind, tags: [], scopes: [] });
  stage = "open isolated UI";
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: "chrome" });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  let url;
  app = await startLocalHttp({ mode: "vault-mcp", store, open: async u => { url = u; } });
  await page.goto(app.url);
  await page.locator("#unlock").click();
  await page.locator("#workspace").waitFor();
  const a = add("SSH password", "ssh-login", { connection: ssh, password });
  const b = add("SSH key", "ssh-key", { connection: { ...ssh, fingerprint }, privateKey: userKey.private, passphrase });
  const c = add("Reports", "database", { connection: database, password });
  const tools = app.requests.tools();
  const call = async (name, args) => {
    const result = await tools.find(tool => tool.name === name).run(args);
    const raw = JSON.stringify(result);
    for (const v of [password, passphrase, "PRIVATE KEY", "fixture_reader", host, fingerprint]) assert(!raw.includes(v));
    return result;
  };
  async function request(item, task) {
    const share = await call("vault_request_share", { alias: item.alias });
    await page.goto("about:blank");
    await page.goto(url);
    await page.locator("#submit").click();
    await page.locator("#modal").waitFor({ state: "hidden" });
    const { itemId } = await call("vault_request_status", { requestId: share.requestId });
    assert(itemId);
    const { requestId } = await call("vault_request_access", { itemId, ...task });
    await page.goto("about:blank");
    await page.goto(url);
    await page.locator("pre.request-note").waitFor();
    assert((await page.locator("#fields").textContent()).includes(host));
    assert(!(await page.content()).includes(password));
    await assert.rejects(call("vault_run_action", { requestId }));
    return { requestId };
  }
  async function execute(ticket, success = true) {
    await page.locator("#submit").click();
    await page.locator("#modal").waitFor({ state: "hidden" });
    assert.equal((await call("vault_request_status", ticket)).state, "approved");
    const run = () => call("vault_run_action", ticket);
    const result = success ? await run() : await assert.rejects(run, /Action could not complete/);
    await assert.rejects(run);
    return result;
  }
  stage = "deny";
  const disk = { action: "ssh-disk" };
  const denied = await request(a, disk);
  await page.getByRole("button", { name: "Deny request" }).click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  await assert.rejects(call("vault_run_action", denied));
  assert.equal(connections, 0);
  stage = "reject wrong host key";
  const wrong = await request(a, disk);
  const pin = page.getByLabel("Trusted SSH host fingerprint");
  await pin.fill("SHA256:" + "A".repeat(43));
  await execute(wrong, false);
  assert.equal(accepted.length, 0);
  stage = "SSH password";
  const first = await request(a, disk);
  await pin.fill(fingerprint);
  assert((await execute(first)).totalKiB > 0);
  stage = "SSH encrypted key";
  assert((await execute(await request(b, disk))).totalKiB > 0);
  assert.deepEqual(accepted, ["password", "publickey"]);
  console.log("PASS SSH password and encrypted key, actual df, deny without connection, host pin rejection, replay refusal");
  stage = "PostgreSQL TLS policy";
  await execute(await request(c, { action: "db-check" }), false);
  for (const [task, expected] of [
    [{ action: "db-check" }, { connected: true }],
    [{ action: "db-count", table: "sample" }, { count: 3 }],
    [{ action: "db-nulls", table: "sample", column: "n" }, { count: 1 }],
  ]) {
    stage = task.action;
    const ticket = await request(c, task);
    await page.locator(".check input").check();
    assert.deepEqual(await execute(ticket), expected);
  }
  assert.equal(store.list().flatMap(item => item.grants).length, 0);
  const index = readFileSync(join(dir, "vault", "index.json"), "utf8");
  for (const v of [password, passphrase, "PRIVATE KEY", "fixture_reader", host, fingerprint]) assert(!index.includes(v));
  for (const item of store.list()) store.delete(item.id);
  console.log("PASS PostgreSQL authenticated reader, TLS fail closed, count=3, nulls=1, one-time grants, private index");
} catch (error) {
  // Assertions, process command lines and transport messages may contain fixture material.
  console.error("FAIL", stage, error.name, error.code ?? "", error.stack?.split("\n").filter(line => line.includes("verify-vault-remote.mjs:")).at(0)?.trim());
  process.exitCode = 1;
} finally {
  await browser?.close();
  app?.close();
  server.close();
  await admin?.end({ timeout: 0 });
  if (pg) run("pg_ctl", ["-D", root, "-m", "immediate", "-w", "stop"]);
  if (keychain) security("delete-keychain");
  rmSync(dir, { recursive: true, force: true });
}
