#!/usr/bin/env node
// Interactive acceptance check. There is no device prompt without a named
// action. The isolated Vault never creates, reads or modifies an OS item.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const action = process.argv[2];
assert(["approve", "cancel", "timeout", "restart"].includes(action), "Select approve, cancel, timeout or restart");
assert(["darwin", "win32"].includes(process.platform), "Use macOS or Windows 11");
const cli = fileURLToPath(new URL("../packages/agent-vault/dist/cli.js", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "vault-auth-"));
const env = { ...process.env, AGENT_CONNECTOR_DATA_DIR: dir, AGENT_CONNECTOR_BROWSER: "never" };
mkdirSync(join(dir, "vault"), { mode: 0o700 });
writeFileSync(join(dir, "vault", "index.json"), JSON.stringify({
  version: 1, items: [], events: [], protection: { epoch: randomUUID(), minutes: 1 },
}), { mode: 0o600 });

async function session(fn) {
  const child = spawn(process.execPath, [cli, "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"], timeout: 150000 });
  const closed = once(child, "close");
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith("http://127.0.0.1:")) continue;
      const { origin, hash } = new URL(line);
      const { token } = await (await fetch(origin + "/api/launch", { method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ code: new URLSearchParams(hash.slice(1)).get("launch"), page: "0".repeat(64) }) })).json();
      const headers = { Origin: origin, "X-AC-Local": token,
        "Content-Type": "application/json" };
      const api = async (unlock = false) => {
        const response = await fetch(origin + "/api/vault" + (unlock ? "/unlock" : ""), {
          headers, signal: AbortSignal.timeout(70000), redirect: "error",
          ...(unlock ? { method: "POST", body: "{}" } : {}),
        });
        if (!unlock) assert.equal(response.status, 200);
        return response.json();
      };
      assert.equal((await api()).protection.locked, true);
      await fn(api);
      return;
    }
    throw new Error("Vault did not start");
  } finally {
    child.kill();
    await closed;
  }
}

try {
  await session(async api => {
    if (action === "restart") return;
    console.log("Use only the OS dialog. Requested check:", action);
    const start = performance.now();
    const result = await api(true);
    if (action === "approve") {
      assert.equal(result.ok, true);
      assert.equal((await api()).protection.locked, false);
      console.log("PASS device verification. Checking restart and one-minute auto-lock.");
      await session(async () => {});
      console.log("PASS new process starts locked");
      await wait(Math.max(0, result.protection.expiresAt - Date.now()) + 250);
      assert.equal((await api()).protection.locked, true);
      console.log("PASS automatic relock");
    } else {
      if (action === "cancel") assert.equal(result.error, "verification-cancelled");
      else {
        assert(performance.now() - start >= 55000, "A fast failure is not a timeout");
        assert.equal(result.error, "verification-unavailable");
      }
      assert.equal((await api()).protection.locked, true);
      console.log("PASS remained locked after", action);
    }
  });
  if (action === "restart") {
    await session(async () => {});
    console.log("PASS both fresh processes started locked");
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
