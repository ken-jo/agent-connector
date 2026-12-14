import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("isolated helper exchanges only labels and indexed replies with the SDK", { timeout: 15000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "ac-jetbrains-dialog-"));
  const sdk = new URL("../../dist/sdk/index.js", import.meta.url);
  const helper = readFileSync(new URL("./resources/receiver.mjs", import.meta.url), "utf8");
  const previous = process.env.AGENT_CONNECTOR_DATA_DIR;
  process.env.AGENT_CONNECTOR_DATA_DIR = home;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", helper, fileURLToPath(sdk)], {
    env: { HOME: home, AGENT_CONNECTOR_DATA_DIR: home }, stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => {
    child.kill();
    if (previous === undefined) delete process.env.AGENT_CONNECTOR_DATA_DIR;
    else process.env.AGENT_CONNECTOR_DATA_DIR = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const { requestInteraction } = await import(sdk);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const line = async () => (await lines.next()).value;
  assert.equal(await line(), "ready");
  const ask = (kind, labels = [], signal) => requestInteraction("agent-manager", kind, "공개 질문", labels, signal);
  for (const [kind, labels, index, expected] of [
    ["confirm", [], 1, { status: "accepted", value: "Yes" }],
    ["approve", [], 0, { status: "declined" }],
    ["select", ["하나", "둘"], 1, { status: "accepted", value: "둘" }],
    ["select", ["하나", "둘"], -1, { status: "cancelled" }],
    ["confirm", [], 99, { status: "cancelled" }],
  ]) {
    const answer = ask(kind, labels);
    const [command, id, type, question, ...options] = (await line()).split("\t");
    assert.equal(command, "ask");
    assert.equal(type, kind);
    assert.equal(Buffer.from(question, "base64").toString(), "공개 질문");
    if (labels.length) assert.deepEqual(options.map(s => Buffer.from(s, "base64").toString()), labels);
    child.stdin.write("999\t0\n" + id + "\t" + index + "\n");
    assert.deepEqual(await answer, expected);
  }
  const controller = new AbortController();
  const answer = ask("confirm", [], controller.signal);
  const id = (await line()).split("\t")[1];
  controller.abort();
  assert.equal((await answer).status, "cancelled");
  assert.equal(await line(), "cancel\t" + id);
  const exited = once(child, "exit");
  child.stdin.end();
  assert.equal((await exited)[0], 0);
  assert.equal(existsSync(join(home, "interactions", "agent-manager.json")), false);
});
