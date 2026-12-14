import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { register } from "./register.mjs";

function fixture(choices = []) {
  const handlers = new Map();
  const tools = new Map();
  const calls = [];
  const writes = [];
  const ctx = { subscriptions: [] };
  const ui = {
    lm: { registerTool(id, tool) {
      tools.set(id, tool);
      return { dispose: () => tools.delete(id) };
    } },
    LanguageModelToolResult: class { constructor(content) { this.content = content; } },
    LanguageModelTextPart: class { constructor(value) { this.value = value; } },
    CancellationTokenSource: class {
      token = {};
      cancel() { this.token.cancelled = true; }
      dispose() {}
    },
    window: {
      async showWarningMessage(message, options, ...items) {
        calls.push(["warning", message, options, items]);
        if (options?.modal) return items[choices.shift()];
      },
      async showInformationMessage(message, options, ...items) {
        calls.push(["info", message, options, items]);
        if (options?.modal) return items[choices.shift()];
      },
      async showInputBox(options, token) { calls.push(["input", options, token]); return choices.shift(); },
      async showQuickPick(items, options) { calls.push(["pick", items, options]); return items[choices.shift()]; },
    },
    commands: { registerCommand(id, fn) {
      handlers.set(id, fn);
      return { dispose: () => handlers.delete(id) };
    } },
  };
  const receiver = { close() { this.closed = true; } };
  const publicReceiver = { close() { this.closed = true; } };
  register(ctx, ui, {
    store: { status: () => ({ available: true }), create: (...args) => writes.push(args) },
    async listenPublic(id, driver) {
      assert.equal(id, "agent-manager");
      publicReceiver.driver = driver;
      return publicReceiver;
    },
    async listen(id, handle) {
      assert.equal(id, "agent-vault");
      receiver.handle = handle;
      return receiver;
    },
  });
  return { handlers, calls, writes, receiver, publicReceiver, ui, tools,
    async invoke(id, input, token = { onCancellationRequested() { return { dispose() {} }; } }) {
      const response = await tools.get("agentConnector_" + id).invoke({ input }, token);
      return JSON.parse(response.content[0].value);
    },
    run: id => handlers.get("agentConnector." + id)(),
    dispose: () => ctx.subscriptions.forEach(sub => sub.dispose()) };
}

test("registers every contributed command and disposes them", () => {
  const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url)));
  const app = fixture();
  assert.deepEqual([...app.handlers.keys()].sort(), manifest.contributes.commands.map(c => c.command).sort());
  assert.deepEqual([...app.tools.keys()].sort(), manifest.contributes.languageModelTools.map(t => t.name).sort());
  app.dispose();
  assert.equal(app.handlers.size, 0);
  assert.equal(app.tools.size, 0);
});
test("SDK decisions use modal prompts, default to denial, and respect dismissal", async () => {
  const app = fixture([0, 1, undefined, 1]);
  assert.deepEqual(await app.run("approve"), { status: "declined" });
  assert.equal(app.calls[0][2].modal, true);
  assert.equal(app.calls[0][3][0].title, "Deny");
  assert.equal((await app.run("confirm")).status, "accepted");
  assert.equal((await app.run("approve")).status, "cancelled");
  assert.deepEqual(await app.run("select"), { status: "accepted", value: "Usage" });
});
test("local save uses the masked input and returns only status", async () => {
  const app = fixture(["public-label", 0, "synthetic-only"]);
  assert.equal(await app.run("vaultAdd"), "saved");
  assert.deepEqual(app.writes, [["public-label", "generic", "synthetic-only"]]);
  assert.equal(app.calls[2][1].password, true);
  assert(!JSON.stringify(app.calls).includes("synthetic-only"));
});
test("the receiver requires confirmation and stops on disposal", async () => {
  const app = fixture([0, 1, "synthetic-only"]);
  assert.equal(await app.run("vaultStart"), "declined");
  assert.equal(app.receiver.handle, undefined);
  assert.equal(await app.run("vaultStart"), "active");
  const result = await app.receiver.handle({ alias: "demo", provider: "generic" }, new AbortController().signal);
  assert.equal(result, "saved");
  assert.equal(app.writes.length, 1);
  app.dispose();
  assert.equal(app.receiver.closed, true);
});
test("cancellation prevents a late write and concurrent input is refused", async () => {
  const app = fixture([1]);
  await app.run("vaultStart");
  const controller = new AbortController();
  let finish;
  app.ui.window.showInputBox = () => new Promise(resolve => { finish = resolve; });
  const pending = app.receiver.handle({ alias: "demo", provider: "generic" }, controller.signal);
  assert.equal(await app.run("vaultAdd"), "busy");
  controller.abort();
  finish("late-value");
  assert.equal(await pending, "cancelled");
  assert.equal(app.writes.length, 0);
});
test("model tools request public preferences and reject invalid inputs", async () => {
  const app = fixture([1, 0, 1]);
  const question = { message: "Choose a language", choices: ["Korean", "English"], kind: "select" };
  assert.deepEqual(await app.invoke("preference", question), { status: "accepted", value: "English" });
  assert.equal((await app.invoke("preference", { kind: "confirm", message: "Use headings?" })).status, "declined");
  assert.equal((await app.invoke("preference", { kind: "approve", message: "Use a compact layout?" })).status, "accepted");
  assert.equal((await app.invoke("preference", { ...question, unknown: true })).status, "failed");
  assert.equal((await app.invoke("preference", { ...question, choices: ["only"] })).status, "failed");
  assert.equal(app.calls.length, 3);
});
test("model vault tool delegates to a masked prompt, accepts only a public label and provider", async () => {
  const app = fixture(["synthetic-only"]);
  const args = { alias: "demo", provider: "generic" };
  assert.deepEqual(await app.invoke("vaultSave", { ...args, value: "bad" }), { status: "failed" });
  assert.equal(app.calls.length, 0);
  assert.deepEqual(await app.invoke("vaultSave", args), { status: "saved" });
  assert.equal(app.calls[0][1].password, true);
  assert.equal(app.writes.length, 1);
  assert(!JSON.stringify(app.calls).includes("synthetic-only"));
});
test("cancelled model tools cannot save a late input", async () => {
  const app = fixture();
  let stop, finish;
  app.ui.window.showInputBox = () => new Promise(resolve => { finish = resolve; });
  const pending = app.invoke("vaultSave", { alias: "demo", provider: "generic" }, {
    onCancellationRequested(handler) { stop = handler; return { dispose() {} }; },
  });
  stop();
  finish("late");
  assert.deepEqual(await pending, { status: "cancelled" });
  assert.equal(app.writes.length, 0);
});
test("Manager routes opt-in public choices to a separate native UI and releases the receiver", async () => {
  const app = fixture([1]);
  assert.equal(app.publicReceiver.driver, undefined);
  assert.equal(await app.run("managerStart"), "active");
  const choice = await app.publicReceiver.driver.choose("View?", ["A", "B"], new AbortController().signal, "select");
  assert.equal(choice, "B");
  assert.equal(app.receiver.handle, undefined);
  assert.equal(app.writes.length, 0);
  await app.run("managerStop");
  assert.equal(app.publicReceiver.closed, true);
});
