// npm run build:vault && npm ci --prefix site && xvfb-run node --test tests/vault/tabs.browser.mjs
// Linux only. The built MCP server, agent-vault run and Chrome are real. A
// stand-in keyring holds synthetic values, and xdg-open leads to this Chrome.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../../site/package.json", import.meta.url))("playwright-core");
const dist = path => fileURLToPath(new URL("../../packages/agent-vault/dist/" + path, import.meta.url));
const secret = "synthetic-tab-secret";
const chrome = process.env.CHROME_BIN || execFileSync("sh", ["-c", "command -v google-chrome || command -v chromium"]).toString().trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let root, env, browser, context;

async function until(check, what) {
  for (const end = Date.now() + 10_000; Date.now() < end; await pause(50)) {
    const value = await check();
    if (value) return value;
  }
  assert.fail("Timed out: " + what);
}
const tabs = () => context.pages().filter(page => page.url().includes("/vault"));
const oneTab = what => until(() => tabs().length === 1 && tabs()[0], what);
const noTabs = what => until(() => !tabs().length, what);

before(async () => {
  root = mkdtempSync(join(tmpdir(), "vault-tabs-"));
  const bin = join(root, "bin"), profile = join(root, "profile");
  for (const dir of [bin, profile, join(root, "keys"), join(root, "data")]) mkdirSync(dir);
  const script = (name, text) => { writeFileSync(join(bin, name), text); chmodSync(join(bin, name), 0o755); };
  script("secret-tool", `#!/bin/sh
for last; do :; done
case "$1" in
  store) cat > "${root}/keys/$last" ;;
  lookup) cat "${root}/keys/$last" ;;
  clear) rm -f "${root}/keys/$last" ;;
esac
`);
  // Chrome passes the address to the window that already uses this profile.
  script("xdg-open", `#!/bin/sh
echo opened >> "${root}/opened"
exec "${chrome}" --no-sandbox --user-data-dir="${profile}" "$1" >/dev/null 2>&1
`);
  env = { ...process.env, PATH: bin + delimiter + process.env.PATH, HOME: root, AGENT_CONNECTOR_DATA_DIR: join(root, "data"), AGENT_CONNECTOR_BROWSER: "always" };
  browser = spawn(chrome, ["--no-sandbox", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });
  const port = await until(() => { try { return readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { return ""; } }, "Chrome to start");
  // The defaults would report every tab as visible.
  context = (await chromium.connectOverCDP("http://127.0.0.1:" + port, { noDefaults: true })).contexts()[0];
});
after(async () => {
  browser?.kill();
  await pause(500);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const opened = () => { try { return readFileSync(join(root, "opened"), "utf8").trim().split("\n").length; } catch { return 0; } };

async function agent(t) {
  const child = spawn(process.execPath, [dist("mcp.js")], { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", line => { const reply = JSON.parse(line); waiting.get(reply.id)?.(reply); });
  let id = 0;
  const send = (method, params) => new Promise(resolve => {
    waiting.set(++id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tabs", version: "1" } });
  t.after(() => child.kill());
  return {
    close: () => child.stdin.end(),
    call: async (name, args = {}) => {
      const { result } = await send("tools/call", { name, arguments: args });
      assert(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
  };
}
/** Types the prefix from vault_search into a shell, as an agent does. */
function shell(line) {
  const child = spawn("sh", ["-c", line], { env, stdio: ["ignore", "pipe", "pipe"] });
  const result = { out: "", err: "" };
  child.stdout.on("data", chunk => { result.out += chunk; });
  child.stderr.on("data", chunk => { result.err += chunk; });
  return new Promise(resolve => child.once("close", code => resolve({ ...result, code })));
}
async function saveKey(session, alias, programs = "") {
  const request = await session.call("vault_request_save", { alias, provider: "generic", prefill: { kind: "token" } });
  const page = await oneTab("the save tab");
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.locator(".key-entry").fill(secret);
  await page.getByLabel("Only for program · optional", { exact: true }).fill(programs);
  await page.locator("#submit").click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual(await session.call("vault_request_status", { requestId: request.requestId }), { state: "saved" });
  const found = (await session.call("vault_search", { query: alias }))[0];
  return { page, prefix: found.run.replace("NAME=", "DEMO_KEY="), found };
}
const show = `node -e 'console.log(process.env.DEMO_KEY.length, process.env.DEMO_KEY)'`;

test("one save and later commands need one tab, which closes itself", async t => {
  const session = await agent(t);
  const { prefix } = await saveKey(session, "first");
  await noTabs("the finished tab to close");
  const before = opened();
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await shell(prefix + " " + show), { code: 0, out: secret.length + " [hidden by Agent Vault]\n", err: "" });
  }
  assert.equal((await shell(prefix + " sh -c 'exit 7'")).code, 7);
  assert.equal(opened(), before);
  assert.equal(tabs().length, 0);
});

test("a visible tab takes the next request, and a hidden one is replaced", async t => {
  const owner = await agent(t);
  await saveKey(owner, "second", "node");
  await noTabs("the finished tab to close");
  const session = await agent(t);
  await session.call("vault_open");
  const page = await oneTab("the opened Vault");
  await page.getByText("second", { exact: true }).first().waitFor();
  const prefix = (await session.call("vault_search", { query: "second" }))[0].run.replace("NAME=", "DEMO_KEY=");
  const before = opened();
  // The first use shows in the tab that is already in view.
  const first = shell(prefix + " " + show);
  await page.getByText("Let this session use second?").waitFor();
  assert.match(await page.locator("#modal").textContent(), /process\.env\.DEMO_KEY/);
  assert.equal(opened(), before);
  await page.getByRole("button", { name: "Allow for this session" }).click();
  assert.equal((await first).code, 0);
  // Opened by the user, so it stays.
  await pause(3000);
  assert.equal(tabs().length, 1);
  const refused = await shell(prefix + " printenv DEMO_KEY");
  assert.equal(refused.code, 1);
  assert.match(refused.err, /second can only be used with node\.\n.*printenv, call vault_request_program/);
  // Behind another tab it cannot come forward, so a new one takes its place.
  const other = await context.newPage();
  await until(() => page.evaluate(() => document.hidden), "the tab to be hidden");
  await pause(200);
  await session.call("vault_request_program", { alias: "second", program: "printenv" });
  await until(() => page.isClosed(), "the hidden tab to close");
  const next = await oneTab("the new tab");
  assert.equal(opened(), before + 1);
  assert.equal(await next.evaluate(() => document.hidden), false);
  assert.equal(await next.getByLabel("Only for program", { exact: true }).inputValue(), "node, printenv");
  await next.getByRole("button", { name: "Save change" }).click();
  await noTabs("the finished tab to close");
  assert.deepEqual(await shell(prefix + " printenv DEMO_KEY"), { code: 0, out: "[hidden by Agent Vault]\n", err: "" });
  await other.close();
});

test("a tab closes with its agent session", async t => {
  const session = await agent(t);
  await session.call("vault_open");
  const page = await oneTab("the opened Vault");
  await page.locator("#workspace").waitFor();
  await page.locator('a[href="#activity"]').click();
  await page.locator('a.nav-link[href="#keys"]').click();
  session.close();
  await noTabs("the tab of an ended session to close");
});

test("a tab that the user keeps using stays open, and denial reaches the command", async t => {
  const session = await agent(t);
  const { run } = (await session.call("vault_search", { query: "first" }))[0];
  const first = shell(run + " env");
  const page = await oneTab("the approval tab");
  await page.getByRole("button", { name: "Deny request" }).click();
  const reply = await first;
  assert.equal(reply.code, 1);
  assert.match(reply.err, /denied/);
  await page.locator("#main").click();
  await pause(3500);
  assert.equal(tabs().length, 1);
});
