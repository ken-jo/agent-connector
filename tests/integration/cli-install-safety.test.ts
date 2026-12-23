/** Install safety over the BUILT bin: parallel installs, and a package run by npx. */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { tempDir } from "../support/env.js";

const REPO_ROOT = join(__dirname, "..", "..");
const CLI = join(REPO_ROOT, "dist", "cli.js");

let home: string;
beforeAll(() => {
  if (!existsSync(CLI)) execFileSync("npm", ["run", "build"], { cwd: REPO_ROOT, stdio: "ignore" });
}, 180_000);
beforeEach(() => {
  home = tempDir("ac-safety-");
  mkdirSync(join(home, ".cursor"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const env = () => ({ ...process.env, HOME: home, USERPROFILE: home, AGENT_CONNECTOR_DATA_DIR: join(home, "data") });
const servers = () => JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers;

it("keeps every entry when connectors are installed at the same time", async () => {
  const ids = ["conn-a", "conn-b", "conn-c", "conn-d", "conn-e"];
  await Promise.all(ids.map((id) => {
    const config = join(home, `${id}.json`);
    writeFileSync(config, JSON.stringify({ id, displayName: id, version: "1.0.0", server: { transport: "stdio", command: "node", args: ["s.js"] } }));
    const child = spawn(process.execPath, [CLI, "install", "--connector", config, "--targets", "cursor"], { env: env(), cwd: home, stdio: "ignore" });
    return new Promise((resolve) => child.on("exit", resolve));
  }));
  expect(Object.keys(servers()).sort()).toEqual(ids);
  expect(existsSync(join(home, "data", "install.lock"))).toBe(false);
}, 60_000);

it("does not point hosts into the npx cache", () => {
  const modules = join(home, "npm", "_npx", "abc", "node_modules");
  const pkg = join(modules, "@acme", "db");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(join(modules, "@ken-jo"));
  symlinkSync(REPO_ROOT, join(modules, "@ken-jo", "agent-connector"), "junction");
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@acme/db", version: "1.0.0", type: "module" }));
  writeFileSync(join(pkg, "server.mjs"), "");
  writeFileSync(join(pkg, "c.mjs"), `import { fileURLToPath } from "node:url";
export default { id: "acme-db", displayName: "Acme", version: "1.0.0",
  server: { transport: "stdio", command: "node", args: [fileURLToPath(new URL("./server.mjs", import.meta.url))] } };`);
  writeFileSync(join(pkg, "bin.mjs"), `import { createConnectorCli } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, "dist", "cli", "sdk.js")).href)};
process.exitCode = await createConnectorCli({ name: "acme-db", connector: new URL("./c.mjs", import.meta.url) }).run();`);
  const run = spawnSync(process.execPath, [join(pkg, "bin.mjs"), "install", "--targets", "cursor"], { env: env(), cwd: home, encoding: "utf8" });
  expect({ status: run.status, signal: run.signal, stderr: run.stderr }).toEqual({ status: 0, signal: null, stderr: "" });
  expect(run.stdout).toContain("Installed acme-db");
  const server = servers()["acme-db"].args.at(-1) as string;
  expect(server).not.toContain("_npx");
  rmSync(join(home, "npm"), { recursive: true });
  expect(existsSync(server)).toBe(true);
}, 60_000);
