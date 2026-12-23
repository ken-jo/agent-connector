// npm ci --prefix site && node --test tests/vault/ui.browser.mjs
// Browser requests are fulfilled from source assets and synthetic fixtures.
// No live Vault process, OS sign-in dialog or real credentials are involved.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../../site/package.json", import.meta.url))("playwright-core");
const base = "http://127.0.0.1:30381";
const assets = new Map([
  ["/vault", "vault/ui/index.html"], ["/vault.js", "vault/ui/vault.js"],
  ["/vault.css", "vault/ui/vault.css"], ["/local.css", "local/ui/local.css"], ["/local.js", "local/ui/local.js"],
]);
let browser;
before(async () => {
  browser = await chromium.launch(process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" });
});
after(async () => browser?.close());

async function fixture(t, { width = 1100, tab = "keys", caller = null } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 740 } });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  const start = Date.now();
  await page.clock.setFixedTime(start);
  const protection = { method: "macos", locked: false, minutes: 5, expiresAt: start + 300000 };
  const item = { id: "entry", alias: "Research key", grants: caller ? [caller] : [],
    provider: "brave-search", updatedAt: new Date(start).toISOString() };
  const vault = { protection, manager: false, caller, status: { backend: "keychain", available: true },
    items: [item], activity: [], requests: [] };
  const api = { vault, start, page, protection, requests: [], launches: [], failure: null };
  await page.route("**/*", async route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== base) return route.abort();
    const file = assets.get(pathname);
    if (file) return route.fulfill({ path: fileURLToPath(new URL("../../src/" + file, import.meta.url)) });
    if (pathname === "/api/launch") {
      assert.equal(new URL(page.url()).hash.includes("launch"), false);
      const { code, page: nonce } = request.postDataJSON();
      assert.equal(code, "fixture");
      assert.match(nonce, /^[0-9a-f]{64}$/);
      api.launches.push(nonce);
      if (api.launch) return api.launch(route);
      return route.fulfill({ json: { token: "session" } });
    }
    if (pathname.startsWith("/api/vault")) assert.equal(request.headers()["x-ac-local"], "session");
    if (pathname === "/api/vault") {
      if (api.ended) return route.fulfill({ status: 403, json: { error: api.ended } });
      if (api.offline) return route.abort("connectionrefused");
      return route.fulfill({ json: protection.locked ? { manager: false, protection, waiting: api.waiting, open: api.stillOpen || 0 } : vault });
    }
    if (pathname === "/api/watch") {
      if (request.method() === "GET") return route.fulfill({ status: 404, json: {} });
      return route.fulfill({ json: { ok: true } });
    }
    if (!pathname.startsWith("/api/vault/")) return route.abort();
    const verb = pathname.split("/").pop();
    api.requests.push(verb);
    if (api.failure) return route.fulfill({ status: api.failure.status || 400, json: { error: api.failure.code } });
    if (verb === "lock" || verb === "interval") {
      if (verb === "interval") protection.minutes = request.postDataJSON().minutes;
      protection.locked = true;
      protection.expiresAt = null;
    } else if (verb === "unlock") {
      protection.locked = false;
      protection.expiresAt = start + protection.minutes * 60000;
    }
    return route.fulfill({ json: { ok: true, protection } });
  });
  api.open = () => page.goto(base + "/vault#launch=fixture&page=" + tab);
  return api;
}

async function assertClean(page) {
  assert.equal(await page.locator("#workspace").isVisible(), false);
  assert.equal(await page.locator("dialog[open], input[type=password]").count(), 0);
  assert.equal(await page.locator("#fields").textContent(), "");
  assert.equal(await page.locator("#search").inputValue(), "");
  assert.doesNotMatch(await page.locator("body").textContent(), /Research key|session-example|fixture query/);
}

test("a reload during launch repeats the same request", async t => {
  const api = await fixture(t);
  api.launch = route => { api.launch = null; return route.abort(); };
  await api.open();
  await api.page.reload();
  await api.page.locator("#workspace").waitFor();
  assert(api.launches.length >= 2);
  assert.equal(new Set(api.launches).size, 1);
});

test("only a reused link warns that another program may have read it", async t => {
  for (const [error, warned] of [["launch-reused", true], ["invalid-launch", false]]) {
    const api = await fixture(t);
    api.launch = route => route.fulfill({ status: 403, json: { error } });
    await api.open();
    await api.page.locator("#unavailable").waitFor();
    assert.equal(/another program/.test(await api.page.locator("#offline-help").textContent()), warned, error);
  }
});

test("standalone Vault unlock requires a click, survives cancellation and locks on interval change", async t => {
  const api = await fixture(t);
  const { page, protection } = api;
  Object.assign(protection, { method: "windows-hello", locked: true, expiresAt: null });
  await api.open();
  await page.locator("#unlock").waitFor();
  assert.match(await page.locator("#unlock-help").textContent(), /Windows Hello/);
  assert.deepEqual(api.requests, []);
  assert.equal(await page.locator("#return-manager").isVisible(), false);
  api.failure = { code: "verification-cancelled" };
  await page.locator("#unlock").click();
  await page.locator("#unlock-error").waitFor();
  assert.match(await page.locator("#unlock-error").textContent(), /cancelled/);
  await assertClean(page);
  api.failure = null;
  await page.locator("#unlock").click();
  await page.locator("#workspace").waitFor();
  assert.equal(await page.locator("#manager").isVisible(), false);
  assert.equal(await page.locator("#list").getByText("Share alias").count(), 0);
  await page.locator("#interval").click();
  await page.getByLabel("Lock after").selectOption("1");
  await page.locator("#submit").click();
  await page.locator("#unlock").waitFor();
  assert.match(await page.locator("#unlock-help").textContent(), /1 minute\./);
  assert.deepEqual(api.requests, ["unlock", "unlock", "interval"]);
  await assertClean(page);
});

test("deadline clears a partially entered key and aliases on a narrow screen", async t => {
  const { page, start, open } = await fixture(t, { width: 320 });
  await open();
  await page.locator("#workspace").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.locator("#search").fill("Research key");
  await page.locator("#add").click();
  await page.locator(".key-entry").fill("synthetic");
  await page.clock.setFixedTime(start + 301000);
  await page.locator("#unlock").waitFor();
  await assertClean(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test("an unconfirmed Lock all shows an error after refresh and remains retryable", async t => {
  const api = await fixture(t);
  const { page } = api;
  await api.open();
  api.failure = { code: "busy" };
  await page.locator("#lock").click();
  await page.locator("#problem").waitFor();
  const refreshed = page.waitForResponse(base + "/api/vault");
  await page.locator("#refresh").click();
  await refreshed;
  assert.match(await page.locator("#problem").innerText(), /Could not confirm/);
  api.failure = null;
  await page.locator("#lock").click();
  await page.locator("#unlock").waitFor();
  await assertClean(page);
  assert.deepEqual(api.requests, ["lock", "lock"]);
});

test("a disconnected session drops the previous approval dialog and recovers from a fresh snapshot", async t => {
  const caller = "session-example";
  const api = await fixture(t, { caller, tab: "approvals" });
  const { page, vault, start } = api;
  vault.requests.push({ id: "request", itemId: "entry", caller, kind: "access", alias: "Research key",
    provider: "brave-search", expiresAt: start + 120000, query: "fixture query", available: true,
    operation: { id: "web-search", label: "Web search", destination: "api.search.brave.com" } });
  await api.open();
  await page.getByText("Review", { exact: true }).click();
  assert.match(await page.locator("#fields").textContent(), /api.search.brave.com/);
  assert.equal(await page.locator("#submit").textContent(), "Allow once");
  api.offline = true;
  await page.locator("#retry").waitFor();
  await assertClean(page);
  api.offline = false;
  vault.requests = [];
  await page.locator("#retry").click();
  await page.getByText("No requests waiting").waitFor();
  assert.deepEqual(api.requests, []);
});

test("a server-side lock immediately removes private input without a second submission", async t => {
  const api = await fixture(t, { caller: "session-example", tab: "approvals" });
  const { page, vault, start } = api;
  vault.requests.push({ id: "request", kind: "save", alias: "Research key", caller: vault.caller,
    provider: "generic", expiresAt: start + 120000, available: true });
  await api.open();
  await page.getByText("Review", { exact: true }).click();
  assert.equal(await page.locator("#submit").textContent(), "Save credential");
  assert.equal(await page.locator(".check input").count(), 0);
  await page.locator(".key-entry").fill("synthetic");
  api.failure = { status: 423, code: "vault-locked" };
  api.protection.locked = true;
  await page.locator("#submit").click();
  await page.locator("#unlock").waitFor();
  await assertClean(page);
  assert.deepEqual(api.requests, ["create"]);
});

test("imports a synthetic TOTP QR locally and never displays the setup key", async t => {
  const { page, open } = await fixture(t);
  const setup = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  await page.route("**/jsQR.js", route => route.fulfill({
    path: fileURLToPath(new URL("../../node_modules/jsqr/dist/jsQR.js", import.meta.url)),
  }));
  let saved;
  await page.route("**/api/vault/create", route => {
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  await page.locator('a[href="#authenticator"]').click();
  await page.locator("#add-account").click();
  await page.getByLabel("Public alias").fill("Demo");
  await page.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL("fixtures/totp.png", import.meta.url)));
  await page.getByText("QR image read.", { exact: false }).waitFor();
  assert(!(await page.locator("body").innerText()).includes(setup));
  await page.getByRole("button", { name: "Save account" }).click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(saved.provider, "totp");
  assert.equal(saved.alias, "Demo");
  assert(saved.value.includes(setup));
  assert(!(await page.content()).includes(setup));
});

test("an agent request opens only a private, bounded code view with rollover", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
  const item = { id: "test-auth", provider: "totp", alias: "Example", grants: [vault.caller], updatedAt: new Date(start).toISOString() };
  vault.items = [item];
  vault.requests = [{ kind: "authentication", id: "req", caller: vault.caller, itemId: item.id,
    provider: item.provider, alias: item.alias, expiresAt: start + 300000, available: true }];
  let calls = 0;
  await page.route("**/api/vault/*-code", route => {
    const verb = route.request().url().split("/").pop();
    if (verb === "hide-code") return route.fulfill({ json: { ok: true } });
    calls++;
    if (verb === "show-code") {
      assert.deepEqual(route.request().postDataJSON(), { requestId: "req" });
      vault.requests = [];
    }
    return route.fulfill({ json: { code: calls === 1 ? "001234" : "567890", period: 30, expiresAt: start + calls * 30000,
      until: start + 90000, token: "local-example" } });
  });
  await open();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  assert.equal(calls, 0);
  await page.getByRole("button", { name: "Verify and show" }).click();
  await page.getByText("001234").waitFor();
  assert(await page.locator("#modal").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.clock.setFixedTime(start + 31000);
  await page.getByText("567890").waitFor();
  await page.clock.setFixedTime(start + 91000);
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(calls, 2);
  assert(!(await page.content()).includes("567890"));
});

test("only the first explicit display in the unlocking tab uses the recent device check", async t => {
  const { page, vault, start, open, protection } = await fixture(t);
  protection.locked = true;
  protection.expiresAt = null;
  const item = { id: "example", provider: "totp", alias: "Work", grants: [], updatedAt: new Date(start).toISOString() };
  vault.items = [item];
  const firstDisplay = { token: "single-display-test", until: start + 60000 };
  await page.route("**/api/vault/unlock", route => {
    protection.locked = false;
    protection.expiresAt = start + 300000;
    return route.fulfill({ json: { ok: true, protection, firstDisplay } });
  });
  let calls = 0;
  await page.route("**/api/vault/show-code", route => {
    calls++;
    assert.deepEqual(route.request().postDataJSON(), { id: item.id, revision: item.updatedAt, unlockToken: firstDisplay.token });
    return route.fulfill({ json: { code: "012345", period: 30, expiresAt: start + 30000, until: start + 90000, token: "view" } });
  });
  await open();
  await page.locator("#unlock").click();
  await page.locator('a[href="#authenticator"]').click();
  await page.getByRole("button", { name: "Show code", exact: true }).click();
  assert.equal(calls, 0);
  assert(!(await page.content()).includes(firstDisplay.token));
  await page.getByRole("dialog").getByRole("button", { name: "Show code", exact: true }).click();
  await page.getByText("012345").waitFor();
  await page.getByRole("button", { name: "Hide code" }).click();
  await page.getByRole("button", { name: "Show code", exact: true }).click();
  await page.getByRole("button", { name: "Verify and show" }).waitFor();
  assert.equal(calls, 1);
});

test("an SSH draft is editable and missing its password until the user enters it", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
  const prefill = { kind: "ssh-login", host: "dev.example.test", port: 2222, username: "demo",
    tags: ["dev"], scopes: ["read"], expiresOn: "2099-06-01" };
  vault.requests = [{ id: "fixture", kind: "save", caller: vault.caller, provider: "generic",
    alias: "Work", prefill, expiresAt: start + 300000, available: true }];
  let body;
  await page.route("**/api/vault/create", route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const input = name => page.getByLabel(name, { exact: true });
  for (const [name, expected] of [["Credential type","ssh-login"],["Host",prefill.host],["Port","2222"],["Username","demo"],
    ["Tags","dev"],["Permission scopes","read"],["Block use from (UTC)",prefill.expiresOn],["Password",""]]) {
    assert.equal(await input(name).inputValue(), expected);
  }
  assert.equal(await input("Password").getAttribute("type"), "password");
  assert.equal(await page.locator(".check input").count(), 0);
  assert(await page.locator("#modal").evaluate(el => el.scrollWidth <= el.clientWidth));
  await input("Port").fill("2022");
  await input("Username").fill("corrected");
  assert.equal(body, undefined);
  await input("Password").fill("fixture-password");
  await page.locator("#submit").click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual(body.programs, []);
  assert.deepEqual(body.value.connection,{ host: prefill.host, port: 2022, username: "corrected" });
  assert.equal(body.details.kind, "ssh-login");
  assert.equal(body.value.password, "fixture-password");
  assert(!(await page.content()).includes("fixture-password"));
});

test("credential types replace private fields and accept a local multiline key file", async t => {
  const { page, open } = await fixture(t);
  await open();
  await page.locator("#add").click();
  const input = name => page.getByLabel(name, { exact: true });
  const type = input("Credential type");
  await input("Alias").fill("Example");
  await type.selectOption("account");
  await input("Sign-in URL").fill("https://accounts.example.test");
  await input("Password").fill("test-password");
  await type.selectOption("database");
  assert.equal(await input("Password").inputValue(),"");
  assert.equal(await input("Port").inputValue(),"5432");
  await input("Database type").selectOption("mysql");
  assert.equal(await input("Port").inputValue(),"3306");
  await type.selectOption("ssh-key");
  assert.equal(await input("Port").inputValue(),"22");
  await input("Host").fill("test.example");
  await input("Username").fill("demo");
  const sample = "-----BEGIN OPENSSH PRIVATE KEY-----\nZmFrZQ==\n-----END OPENSSH PRIVATE KEY-----\n";
  await input("Private key file").setInputFiles({name:"test.key",mimeType:"text/plain",buffer:Buffer.from(sample)});
  await page.getByText("Private key ready.", {exact:false}).waitFor();
  assert(!(await page.content()).includes("ZmFrZQ=="));
  await input("Passphrase · optional").fill("test-passphrase");
  let body;
  await page.route("**/api/vault/create", route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: {ok:true} });
  });
  await page.locator("#submit").click();
  await page.locator("#modal").waitFor({state:"hidden"});
  assert.equal(body.value.privateKey,sample);
  assert.equal(body.value.passphrase,"test-passphrase");
  assert.equal(body.provider,"generic");
  assert(!JSON.stringify(body).includes("test-password"));
});

const runRequest = (vault, start, item) => ({ id: "req", kind: "run", caller: vault.caller, provider: "generic", itemId: item.id, updatedAt: item.updatedAt,
  alias: item.alias, available: true, expiresAt: start + 300000,
  run: { program: "psql", path: "/usr/bin/psql", command: "psql -h db.example.test -c 'select count(*) from orders'" } });

test("the first use of a credential shows the program and command, with the wider permission folded", async t => {
  for (const [label, scope] of [["Allow until Vault locks"], ["Allow for this session", "session"], ["Deny request", null]]) {
    const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
    const item = vault.items[0];
    Object.assign(item, { grants: [], provider: "generic", programs: scope === "session" ? ["psql"] : undefined });
    vault.requests = [runRequest(vault, start, item)];
    let body;
    await page.route("**/api/vault/" + (scope === null ? "deny" : "allow"), route => {
      body = route.request().postDataJSON();
      vault.requests = [];
      return route.fulfill({ json: { ok: true } });
    });
    await open();
    const modal = page.getByRole("dialog");
    await modal.getByText("Let this session use Research key?").waitFor();
    assert.equal(await modal.locator("pre.request-note").textContent(), vault.requests[0].run.command);
    assert.match(await modal.textContent(), /\/usr\/bin\/psql/);
    assert.equal(/Any program this session runs/.test(await modal.textContent()), scope !== "session");
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
    // Every way to end the dialog sits in its footer, in view without scrolling.
    const shown = () => modal.locator(".buttons button:visible").evaluateAll(all => all.map(b => b.textContent || b.getAttribute("aria-label")));
    assert.deepEqual(await shown(), ["Deny request", "Allow until Vault locks", "More ways to allow"]);
    assert.equal(await modal.locator("#fields button").count(), 0);
    // Enter alone neither allows nor denies.
    assert.equal(await page.evaluate(() => document.activeElement.id), "title");
    await page.keyboard.press("Enter");
    assert.equal(await modal.isVisible(), true);
    assert.equal(body, undefined);
    for (const control of await modal.locator(".buttons button:visible").all()) await assert.doesNotReject(control.click({ trial: true, timeout: 1000 }));
    if (scope === "session") {
      const more = modal.getByRole("button", { name: "More ways to allow" });
      const choice = modal.getByRole("button", { name: label, exact: true });
      // Opening by keyboard keeps the focus on the arrow, so Enter only folds it again.
      await more.focus();
      await page.keyboard.press("Enter");
      assert.equal(await more.getAttribute("aria-expanded"), "true");
      await assert.doesNotReject(choice.click({ trial: true, timeout: 1000 }));
      const [menu, frame] = await Promise.all([choice.boundingBox(), modal.boundingBox()]);
      assert(menu.x >= frame.x && menu.y >= frame.y && menu.x + menu.width <= frame.x + frame.width);
      await page.keyboard.press("Enter");
      assert.equal(await choice.isVisible(), false);
      // Escape folds the choice and leaves the dialog open.
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      assert.equal(await choice.isVisible(), false);
      assert.equal(await modal.isVisible(), true);
      assert.equal(body, undefined);
      await page.keyboard.press("ArrowUp");
      assert.equal(await page.evaluate(() => document.activeElement.id), "more-choice");
    }
    await modal.getByRole("button", { name: label, exact: true }).click();
    await modal.waitFor({ state: "hidden" });
    assert.deepEqual(body, scope === null ? { requestId: "req" } : { requestId: "req", revision: item.updatedAt, ...(scope ? { scope } : {}) });
  }
});

test("without a device lock the only choice is the session, and says so", async t => {
  const { page, vault, start, open, protection } = await fixture(t, { caller: "session-test", tab: "approvals" });
  Object.assign(protection, { method: null, expiresAt: null });
  vault.requests = [runRequest(vault, start, vault.items[0])];
  let body;
  await page.route("**/api/vault/allow", route => { body = route.request().postDataJSON(); vault.requests = []; return route.fulfill({ json: { ok: true } }); });
  await open();
  assert.equal(await page.locator("#more").count(), 0);
  await page.getByRole("button", { name: "Allow for this session" }).click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(body.scope, "session");
});

test("a command that its credential refuses offers only a refusal", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals" });
  vault.requests = [{ ...runRequest(vault, start, vault.items[0]), available: false }];
  await open();
  const modal = page.getByRole("dialog");
  await modal.getByText("cannot be used by this program").waitFor();
  assert.deepEqual(await modal.locator(".buttons button:visible").allTextContents(), ["Deny request"]);
});

test("the user edits the program list an agent asked to extend", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
  const item = vault.items[0];
  Object.assign(item, { provider: "generic", programs: ["psql"] });
  vault.requests = [{ id: "req", kind: "program", program: "node", caller: vault.caller, provider: "generic", itemId: item.id,
    updatedAt: item.updatedAt, alias: item.alias, available: true, expiresAt: start + 300000 }];
  const bodies = [];
  await page.route("**/api/vault/programs", route => { bodies.push(route.request().postDataJSON()); vault.requests = []; return route.fulfill({ json: { ok: true } }); });
  await open();
  const modal = page.getByRole("dialog");
  await modal.getByText("Let node use Research key?").waitFor();
  const list = page.getByLabel("Only for program", { exact: true });
  assert.equal(await list.inputValue(), "psql, node");
  assert.match(await modal.textContent(), /node runs any script it is given/);
  // Enter alone changes nothing, neither on the title nor in the field.
  await page.keyboard.press("Enter");
  await list.press("Enter");
  assert.deepEqual(bodies, []);
  await list.fill("");
  await modal.getByText("Any program will be able to use this credential.").waitFor();
  await list.fill("psql --all");
  await page.locator("#submit").click();
  assert.deepEqual(bodies, []);
  await list.fill("psql, node, ");
  assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator("#submit").click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(bodies, [{ requestId: "req", revision: item.updatedAt, programs: ["psql", "node"] }]);
});

test("Manage shows which programs and sessions can use a credential, and revokes one", async t => {
  const { page, vault, open } = await fixture(t, { caller: "session-test" });
  const item = vault.items[0];
  Object.assign(item, { provider: "generic", programs: ["psql", "pg_dump"] });
  vault.open = { [item.id]: "session" };
  let body;
  await page.route("**/api/vault/revoke", route => {
    body = route.request().postDataJSON();
    item.grants = []; vault.open = {};
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  await page.getByText("psql, pg_dump").waitFor();
  await page.getByText("Open for this session").waitFor();
  await page.getByRole("button", { name: "Manage Research key" }).click();
  await page.getByText("until it ends, even after the automatic lock").waitFor();
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual(body, { id: item.id, caller: "session-test" });
  await page.getByRole("button", { name: "Manage Research key" }).click();
  await page.getByText("The first use asks you.").waitFor();
});

test("the locked screen says which access is left and closes it", async t => {
  const api = await fixture(t);
  const { page, protection, open } = api;
  Object.assign(protection, { locked: true, expiresAt: null });
  api.stillOpen = 1;
  await open();
  await page.getByText("1 credential stays open for this agent session.").waitFor();
  api.stillOpen = 0;
  await page.locator("#lock-rest").click();
  await page.locator("#still-open").waitFor({ state: "hidden" });
  assert.deepEqual(api.requests, ["lock"]);
  await assertClean(page);
});

test("a key for any service gets an address and sending method the user can edit", async t => {
  const { page, vault, open } = await fixture(t, { width: 320 });
  const bodies = [];
  await page.route(/\/api\/vault\/(create|details)$/, route => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  await page.locator("#add").click();
  const input = name => page.getByLabel(name, { exact: true });
  await input("Alias").fill("Example");
  assert.equal(await input("Send key as").isVisible(), false);
  await input("API address · optional").fill("https://api.example.test/v1");
  assert.equal(await input("Header name").isVisible(), false);
  await input("Send key as").selectOption("header");
  await input("Header name").fill("X-Api-Key");
  await input("API key").fill("synthetic");
  assert(await page.locator("#modal").evaluate(el => el.scrollWidth <= el.clientWidth));
  // A built-in service or a login has its own destination.
  await input("Service").selectOption("brave-search");
  assert.equal(await input("API address · optional").isVisible(), false);
  await input("Service").selectOption("generic");
  assert.equal(await input("API address · optional").inputValue(), "");
  await input("API address · optional").fill("https://api.example.test/v1");
  await input("Send key as").selectOption("query");
  await input("Parameter name").fill("api_key");
  await page.locator("#submit").click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual(bodies[0].api, { url: "https://api.example.test/v1", auth: "query", name: "api_key" });
  assert.equal(bodies[0].provider, "generic");

  Object.assign(vault.items[0], { provider: "generic", api: { url: "https://api.example.test", auth: "bearer" } });
  await page.locator("#refresh").click();
  await page.getByText("Sends to api.example.test").waitFor();
  await page.getByRole("button", { name: "Manage Research key" }).click();
  await page.getByRole("button", { name: "Edit details" }).click();
  assert.equal(await input("API address · optional").inputValue(), "https://api.example.test");
  await input("API address · optional").fill("");
  await page.locator("#submit").click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(bodies[1].api, null);
});

test("an API approval shows the exact request without the key and approves only on purpose", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
  const item = vault.items[0];
  Object.assign(item, { provider: "generic", api: { url: "https://api.example.test", auth: "bearer" } });
  const http = { method: "POST", url: "https://api.example.test/v1/issues?draft=1", headers: { "content-type": "application/json" },
    body: '{"title":"<b>Hello</b>"}' };
  vault.requests = [{ id: "req", kind: "access", caller: vault.caller, provider: "generic", itemId: item.id, updatedAt: item.updatedAt,
    alias: item.alias, available: true, expiresAt: start + 300000, http, sendsKeyAs: "Authorization: Bearer ••••" }];
  const bodies = [];
  await page.route("**/api/vault/approve", route => {
    bodies.push(route.request().postDataJSON());
    vault.requests = [];
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  const modal = page.getByRole("dialog");
  await modal.getByText("Allow request to api.example.test?").waitFor();
  assert.deepEqual(await modal.locator("pre").allTextContents(), ["POST " + http.url,
    "Authorization: Bearer ••••\ncontent-type: application/json", http.body]);
  assert.match(await modal.textContent(), /can change data/);
  assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await page.evaluate(() => document.activeElement.id), "title");
  await page.keyboard.press("Enter");
  assert.equal(await modal.isVisible(), true);
  await modal.getByRole("button", { name: "Close and decide later" }).click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(bodies, []);
  assert.equal(await page.getByRole("button", { name: "Review" }).count(), 1);
  await page.getByRole("button", { name: "Review" }).click();
  await modal.getByRole("button", { name: "Allow once" }).click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(bodies, [{ requestId: "req" }]);
});

test("activity shows and searches what was done", async t => {
  const { page, vault, start, open } = await fixture(t, { width: 320 });
  const event = { at: new Date(start).toISOString(), id: "entry", caller: "session-test" };
  vault.activity = [{ ...event, action: "success", detail: "GET api.example.test/v1/items?… · HTTP 200" },
    { ...event, action: "granted" }];
  await open();
  await page.locator("#workspace").waitFor();
  await page.evaluate(() => { location.hash = "activity"; });
  await page.getByText("GET api.example.test/v1/items?… · HTTP 200").waitFor();
  assert.equal(await page.locator(".item.activity").count(), 2);
  await page.locator("#search").fill("api.example.test");
  assert.equal(await page.locator(".item.activity").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test("retrying a closed Vault reports each attempt and how to reopen it", async t => {
  const api = await fixture(t, { width: 320 });
  const { page } = api;
  await api.open();
  await page.locator("#workspace").waitFor();
  api.offline = true;
  await page.locator("#refresh").click();
  await page.locator("#retry").waitFor();
  assert.match(await page.locator("#offline-help").textContent(), /closed or restarted.*cannot reconnect.*reopen Vault/i);
  assert.equal(await page.locator("#retry-status").textContent(), "");
  await page.locator("#retry").click();
  await page.getByText(/Still not connected\. Attempt 1 at /).waitFor();
  await page.locator("#retry").click();
  await page.getByText(/Still not connected\. Attempt 2 at /).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), "retry");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  api.offline = false;
  await page.locator("#retry").click();
  await page.locator("#workspace").waitFor();
  api.offline = true;
  await page.locator("#refresh").click();
  await page.locator("#retry").waitFor();
  assert.equal(await page.locator("#retry-status").textContent(), "");
});

test("a click during a slow check still reports its result", async t => {
  const api = await fixture(t);
  const { page } = api;
  api.offline = true;
  await api.open();
  await page.locator("#retry").waitFor();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(base + "/api/vault", async route => { await held; await route.abort("connectionrefused"); });
  const started = page.waitForRequest(base + "/api/vault");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await started;
  await page.locator("#retry").click();
  await page.getByText("Trying to connect…").waitFor();
  release();
  await page.getByText(/Still not connected\. Attempt 1 at /).waitFor();
});

test("an ended session offers no retry that cannot work", async t => {
  for (const code of ["invalid-session", "invalid-launch", "launch-reused"]) {
    const api = await fixture(t);
    const { page } = api;
    api.ended = code;
    await api.open();
    await page.getByRole("heading", { name: "This window has ended" }).waitFor();
    assert.equal(await page.locator("#retry").isVisible(), false);
    assert.match(await page.locator("#offline-help").textContent(), /Reopen Vault/);
    await assertClean(page);
  }
});

test("the locked screen counts down a waiting request apart from the lock timer", async t => {
  const api = await fixture(t, { caller: "session-example", tab: "approvals", width: 320 });
  const { page, protection, start } = api;
  Object.assign(protection, { method: "windows-hello", locked: true, expiresAt: null });
  const line = page.locator("#lock-request");
  await api.open();
  await page.locator("#unlock").waitFor();
  assert.equal(await line.isVisible(), false);
  api.waiting = { count: 1, expiresAt: start + 272000 };
  await page.getByText("An agent request is waiting. Expires in 4:32").waitFor();
  await page.clock.setFixedTime(start + 222000);
  await page.getByText("An agent request is waiting. Expires in 0:50").waitFor();
  api.waiting = { count: 2, expiresAt: start + 272000 };
  await page.getByText("2 agent requests are waiting. First expires in 0:50").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.clock.setFixedTime(start + 273000);
  api.waiting = undefined;
  await page.getByText("The agent request expired. Ask the agent to send it again.").waitFor();
  assert.equal(await page.locator("#unlock").isEnabled(), true);
  await assertClean(page);
});

test("a GET can be allowed for the session only from the folded choice, with its limits in view", async t => {
  for (const [method, sessionScope] of [["GET", "https://api.example.test/v1"], ["GET", undefined], ["POST", undefined]]) {
    const { page, vault, start, open } = await fixture(t, { caller: "session-test", tab: "approvals", width: 320 });
    const item = vault.items[0];
    Object.assign(item, { provider: "generic", api: { url: "https://api.example.test/v1", auth: "bearer" } });
    vault.requests = [{ id: "req", kind: "access", caller: vault.caller, provider: "generic", itemId: item.id, updatedAt: item.updatedAt,
      alias: item.alias, available: true, expiresAt: start + 300000, sendsKeyAs: "Authorization: Bearer ••••", sessionScope,
      http: { method, url: "https://api.example.test/v1/items", headers: {} } }];
    const bodies = [];
    await page.route("**/api/vault/approve", route => {
      bodies.push(route.request().postDataJSON());
      vault.requests = [];
      return route.fulfill({ json: { ok: true } });
    });
    await open();
    const modal = page.getByRole("dialog");
    await modal.getByText("Allow request to api.example.test?").waitFor();
    if (!sessionScope) {
      assert.equal(await page.locator("#more").count(), 0);
      continue;
    }
    assert.match(await modal.textContent(), /every GET with this key under https:\/\/api\.example\.test\/v1/);
    await page.keyboard.press("Enter");
    await page.locator("#more").click();
    assert.equal(await page.locator("#more-choice").textContent(), "Allow GET for this session");
    await page.keyboard.press("Enter");
    assert.deepEqual(bodies, []);
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.locator("#more").click();
    await page.locator("#more-choice").click();
    await modal.waitFor({ state: "hidden" });
    assert.deepEqual(bodies, [{ requestId: "req", scope: "session" }]);
  }
});

test("an active GET allowance is visible, can be stopped and is marked in activity", async t => {
  const { page, vault, start, open } = await fixture(t, { caller: "session-test" });
  const item = vault.items[0];
  Object.assign(item, { provider: "generic", api: { url: "https://api.example.test/v1", auth: "bearer" } });
  vault.reads = [item.id];
  const event = { at: new Date(start).toISOString(), id: item.id, caller: vault.caller, via: "session" };
  vault.activity = [{ ...event, action: "success", detail: "GET api.example.test/v1/a · HTTP 200" },
    { ...event, action: "approved", detail: "GET under api.example.test/v1" }];
  let body;
  await page.route("**/api/vault/stop-reads", route => {
    body = route.request().postDataJSON();
    vault.reads = [];
    return route.fulfill({ json: { ok: true } });
  });
  await open();
  await page.getByText("GET allowed for this session").waitFor();
  await page.getByRole("button", { name: "Manage Research key" }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual(body, { id: item.id });
  await page.getByText("GET allowed for this session").waitFor({ state: "hidden" });
  await page.locator('a[href="#activity"]').click();
  await page.getByText("Completed under session allowance").waitFor();
  await page.getByText("GET allowed for session").waitFor();
  await page.locator("#search").fill("session allowance");
  assert.equal(await page.locator(".item.activity").count(), 1);
});
