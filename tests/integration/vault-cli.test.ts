/** Agent Vault bundled into the BUILT CLI: its code loads and its packaged files are in place. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const DIST_CLI = join(__dirname, "..", "..", "dist", "cli.js");
let home: string;
let child: ChildProcess;

beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ac-vault-cli-")); });
afterEach(async () => {
  if (child.exitCode === null) {
    const closed = new Promise(resolve => child.once("close", resolve));
    child.kill();
    await closed;
  }
  rmSync(home, { recursive: true, force: true });
});

function start(...args: string[]) {
  child = spawn(process.execPath, [DIST_CLI, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_CONNECTOR_DATA_DIR: join(home, "data") }, stdio: "pipe",
  });
  let output = "";
  child.stderr!.on("data", chunk => { output += chunk; });
  return (match: RegExp) => new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout! }).on("line", line => { output += line + "\n"; if (match.test(line)) resolve(line); });
    child.once("close", () => reject(new Error("Exited early: " + output)));
  });
}

it.each([["vault", ["/vault"]], ["manager", ["/", "/vault"]]] as const)("serves every file of the %s window", async (command, paths) => {
  const line = await start(command, "--no-open")(/http:\/\//);
  const { origin } = new URL(line.match(/http:\/\/\S+/)![0]);
  for (const path of paths) {
    const page = await fetch(origin + path);
    expect(page.status).toBe(200);
    for (const [, file] of (await page.text()).matchAll(/(?:href|src)="(\/[^"]+\.(?:js|css))"/g)) {
      expect((await fetch(origin + file)).status, file).toBe(200);
    }
  }
}, 30_000);

it("answers over vault-mcp", async () => {
  const line = start("vault-mcp")(/"id":2/);
  const send = (message: object) => child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list", params: {} });
  expect(JSON.parse(await line).result.tools.map((tool: { name: string }) => tool.name)).toContain("vault_search");
}, 30_000);
