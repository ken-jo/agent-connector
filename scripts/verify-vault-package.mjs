#!/usr/bin/env node
// Run after building packages/agent-vault. Only installed bins are exercised.
// No provider traffic, OS prompts, key values or real host configurations.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = fileURLToPath(new URL("../packages/agent-vault/", import.meta.url));
const name = "@ken-jo/agent-vault";
const win = process.platform === "win32";
const locked = win || process.platform === "darwin";
const root = mkdtempSync(join(tmpdir(), "vault-pack-"));
const project = join(root, "consumer");
const home = join(root, "home");
const data = join(home, ".agent-connector");
const index = join(data, "vault", "index.json");
const installed = join(project, "node_modules", name);
const manifest = () => JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
const shim = bin => join(project, "node_modules", ".bin", bin + (win ? ".cmd" : ""));
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
  HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  TMPDIR: root, TMP: root, TEMP: root, AGENT_CONNECTOR_DATA_DIR: data,
  npm_config_cache: join(root, "cache"), npm_config_offline: "true",
  npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false",
};
const options = { cwd: project, env, windowsHide: true, timeout: 45_000, encoding: "utf8" };
function npm(...args) {
  const cli = process.env.npm_execpath || (win && join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"));
  return execFileSync(cli ? process.execPath : "npm", [
    ...(cli ? [cli] : []), ...args, "--offline", "--ignore-scripts", "--workspaces=false",
  ], options);
}
function pack(dir) {
  const [result] = JSON.parse(npm("pack", dir, "--pack-destination", root, "--json"));
  assert.equal(result.name, name);
  return { ...result, path: join(root, result.filename) };
}
function command(bin, ...args) {
  assert(existsSync(shim(bin)), "Missing npm bin " + bin);
  // Windows .cmd wrappers require a shell. Execute the installed JS target directly.
  return win ? [process.execPath, [join(installed, manifest().bin[bin]), ...args]] : [shim(bin), args];
}

function checkMcp(version, bin, ...args) {
  checkServer(version, ...command(bin, ...args));
}

function checkServer(version, executable, args) {
  const messages = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {},
      clientInfo: { name: "vault-package-test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "tools/call", params: { name: "vault_search", arguments: { query: "" } } },
  ];
  const input = messages.map(row => JSON.stringify({ jsonrpc: "2.0", ...row }) + "\n").join("");
  const output = execFileSync(executable, args, { ...options, input });
  const replies = output.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3]);
  const [hello, list, search] = replies.map(r => r.result);
  assert.deepEqual(hello.serverInfo, { name: "agent-vault", version });
  assert.deepEqual(list.tools.map(t => t.name).sort(), [
    "vault_open", "vault_request_access", "vault_request_api", "vault_request_authentication", "vault_request_program", "vault_request_save", "vault_request_status",
    "vault_run_action", "vault_search",
  ]);
  const authentication = list.tools.find(t => t.name === "vault_request_authentication");
  const access = list.tools.find(t => t.name === "vault_request_access").inputSchema;
  assert.deepEqual(Object.keys(access.properties).sort(), ["itemId", "query"]);
  assert.equal(access.additionalProperties, false);
  const api = list.tools.find(t => t.name === "vault_request_api").inputSchema;
  assert.deepEqual(Object.keys(api.properties).sort(), ["body", "headers", "itemId", "method", "url"]);
  assert.equal(api.additionalProperties, false);
  const program = list.tools.find(t => t.name === "vault_request_program").inputSchema;
  assert.deepEqual(Object.keys(program.properties), ["alias", "program"]);
  assert.equal(program.additionalProperties, false);
  const prefill = list.tools.find(t => t.name === "vault_request_save").inputSchema.properties.prefill;
  assert.equal(prefill.additionalProperties, false);
  assert.deepEqual(prefill.required, ["kind"]);
  assert.deepEqual(Object.keys(prefill.properties).sort(), [
    "api", "database", "engine", "expiresOn", "host", "kind", "port", "programs", "scopes", "tags", "url", "username",
  ]);
  assert.deepEqual(authentication.inputSchema.required, ["itemId"]);
  assert.deepEqual(Object.keys(authentication.inputSchema.properties), ["itemId"]);
  assert.equal(authentication.inputSchema.additionalProperties, false);
  assert.equal(search.isError, locked);
  if (locked) assert.match(search.content[0].text, /vault locked/i);
  else {
    // Any session finds an alias. Its prefix must start this installed copy.
    const items = JSON.parse(search.content[0].text);
    assert.deepEqual(items.map(item => item.alias), existsSync(index) ? ["fixture"] : []);
    for (const item of items) assert.match(item.run, /^(?:agent-vault|node ".+\/dist\/cli\.js") run --session session-[0-9a-f]{16} --env NAME=fixture --$/);
  }
}

// Hosts copy a plugin into their own cache and expand only the root token.
// Run from a relocated copy so a path from this machine cannot go unnoticed.
function checkPlugin(version) {
  const plugin = join(root, "plugin cache", "agent-vault");
  cpSync(installed, plugin, { recursive: true });
  const read = path => JSON.parse(readFileSync(join(plugin, path), "utf8"));
  const claude = read(".claude-plugin/plugin.json");
  const portable = read("plugin.json");
  for (const [host, manifest, servers, token] of [
    ["Claude Code", claude, claude.mcpServers, "${CLAUDE_PLUGIN_ROOT}"],
    ["Agent Plugins", portable, read("mcp.json").mcpServers, "${PLUGIN_ROOT}"],
  ]) {
    assert.equal(manifest.name, "agent-vault", host);
    assert.equal(manifest.version, version, host + " plugin version must match package.json");
    assert.deepEqual(Object.keys(servers), ["agent-vault"], host);
    const { command: executable, args } = servers["agent-vault"];
    assert.equal(executable, "node", host);
    assert.deepEqual(args, [token + "/dist/mcp.js"], host);
    checkServer(version, process.execPath, args.map(arg => arg.replace(token, plugin)));
  }
  for (const path of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) {
    const { name, plugins } = read(path);
    assert.equal(name, "ken-jo", path);
    assert.deepEqual(plugins.map(p => [p.name, p.source]), [["agent-vault", "./"]], path);
  }
}

async function checkUI() {
  const child = spawn(...command("agent-vault", "--no-open"), { ...options, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith("http://127.0.0.1:")) continue;
      const { origin, hash, pathname } = new URL(line);
      const launch = new URLSearchParams(hash.slice(1)).get("launch");
      assert(launch, "Missing private launch capability");
      const request = (path, init) => fetch(origin + path, {
        redirect: "error", signal: AbortSignal.timeout(3000), ...init,
      });
      for (const path of [pathname, "/vault.js", "/jsQR.js", "/vault.css", "/local.js", "/local.css"]) {
        const response = await request(path);
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert((await response.text()).length > 0, path);
      }
      assert.equal((await request("/api/vault")).status, 403);
      const redeem = page => request("/api/launch", { method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code: launch, page: page.repeat(64) }) });
      const { token } = await (await redeem("a")).json();
      const headers = { "X-AC-Local": token, Origin: origin, "Content-Type": "application/json" };
      assert.equal((await request("/api/inventory", { headers })).status, 404);
      const state = await (await request("/api/vault", { headers })).json();
      assert.equal(state.manager, false);
      assert.equal(state.protection.locked, locked);
      if (locked) {
        assert.deepEqual(Object.keys(state).sort(), ["manager", "open", "protection"]);
        assert.equal(state.protection.minutes, 15, "Existing policy must survive the upgrade");
        const response = await request("/api/vault/create", { method: "POST", headers, body: "{}" });
        assert.equal(response.status, 423);
      } else {
        assert.equal(state.items[0].alias, "fixture");
      }
      assert.equal((await redeem("b")).status, 403, "A launch link must work once");
      assert.equal((await request("/api/vault", { headers })).status, 403);
      return;
    }
    assert.fail("Vault exited without a local UI");
  } finally {
    child.kill();
    await closed;
  }
}

try {
  mkdirSync(join(data, "vault"), { recursive: true });
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), '{"private":true}');
  const tarball = process.argv[2] ? resolve(process.argv[2]) : undefined;
  const candidate = tarball ? {
    ...JSON.parse(npm("pack", tarball, "--json", "--dry-run"))[0], path: tarball,
  } : pack(source);
  assert.equal(candidate.name, name);
  assert.equal(candidate.version, JSON.parse(readFileSync(join(source, "package.json"), "utf8")).version);
  const files = candidate.files.map(file => file.path);
  for (const path of ["LICENSE", "NOTICE", "README.md", "connector.mjs", "dist/cli.js", "dist/mcp.js"]) {
    assert(files.includes(path), "Missing installed asset " + path);
  }
  assert.deepEqual(files.filter(path => path.startsWith("dist/native/")).sort(),
    ["dist/native/Info.plist", "dist/native/agent-vault-auth.m"]);
  assert(!files.some(path => path.startsWith("dist/manager/")), "Manager assets are not part of Vault");
  npm("install", candidate.path);
  const pkg = manifest();
  assert.equal(pkg.version, candidate.version);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    assert.deepEqual(Object.keys(pkg[field] ?? {}), []);
  }
  for (const hook of ["preinstall", "install", "postinstall"]) assert(!pkg.scripts?.[hook]);
  const { default: connector } = await import(pathToFileURL(join(installed, "connector.mjs")));
  assert.equal(connector.id, "agent-vault");
  assert.deepEqual(connector.server, {
    command: process.execPath, transport: "stdio", args: [realpathSync(join(installed, "dist/mcp.js"))],
  });
  if (process.platform === "darwin") {
    const cache = join(home, "Library/Caches/ai.agent-connector.vault.auth");
    assert(!existsSync(cache), "Installing the package must not run a compiler");
    const doctor = (expected = ["available", "unavailable"]) => {
      const result = spawnSync(...command("agent-vault", "doctor"), options);
      assert.equal(result.signal, null);
      const status = JSON.parse(result.stdout);
      // CI and headless Macs may have no enrolled device.
      assert(expected.includes(status.verification), status.verification);
    };
    doctor();
    const entries = readdirSync(cache);
    assert.equal(entries.length, 1);
    assert.match(entries[0], /^[a-f0-9]{64}$/);
    const bundle = join(cache, entries[0], "Agent Vault.app");
    const helper = join(bundle, "Contents/MacOS/Agent Vault");
    accessSync(helper, constants.X_OK);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", bundle], options);
    for (const field of ["CFBundleDisplayName", "CFBundleName", "CFBundleExecutable"]) {
      assert.equal(execFileSync("/usr/bin/plutil", ["-extract", field, "raw", join(bundle, "Contents/Info.plist")], options).trim(), "Agent Vault");
    }
    execFileSync("/usr/bin/lipo", [helper, "-verify_arch", process.arch === "arm64" ? "arm64" : "x86_64"], options);
    const built = statSync(helper);
    doctor();
    assert.equal(statSync(helper).ino, built.ino);
    assert.equal(statSync(helper).mtimeMs, built.mtimeMs);
    assert.deepEqual(readdirSync(cache), entries);
    const marker = join(cache, entries[0], "digest");
    const digest = readFileSync(marker);
    writeFileSync(marker, "incomplete");
    doctor(["build-failed"]);
    writeFileSync(marker, digest);
    const objc = join(installed, "dist/native/agent-vault-auth.m");
    const original = readFileSync(objc);
    writeFileSync(objc, original.toString() + "\n");
    doctor();
    assert.equal(readdirSync(cache).length, 2, "Changed source must use a new build");
    writeFileSync(objc, original);
    console.log("PASS installed Mac build, signature, name, reuse, rejected digest and source invalidation");
  }
  assert.equal(execFileSync(...command("agent-vault", "--version"), options).trim(), candidate.version);
  for (const host of ["omp", "pi"]) {
    const path = execFileSync(...command("agent-vault", "extension", host), options).trim();
    assert.equal(path, realpathSync(join(installed, "dist", host + ".js")));
    const { default: register } = await import(pathToFileURL(path));
    const commands = new Map();
    const tools = new Map();
    register({
      registerCommand: (name, verb) => commands.set(name, verb),
      registerTool: tool => tools.set(tool.name, tool),
    });
    assert.deepEqual([...commands.keys()], ["vault-add"]);
    assert.deepEqual([...tools.keys()], ["vault_save_local"]);
    const save = tools.get("vault_save_local");
    assert.deepEqual(Object.keys(save.parameters.properties), ["alias", "provider"]);
    const denied = await save.execute("check", { alias: "sample" }, undefined, undefined, { hasUI: false });
    assert.match(denied.content[0].text, /Interactive TUI required/);
  }
  console.log("PASS standalone OMP and Pi private input registration");
  const config = JSON.parse(execFileSync(...command("agent-vault", "config"), options));
  const { command: executable, args } = connector.server;
  assert.deepEqual(config, { mcpServers: { [connector.id]: { command: executable, args } } });
  checkMcp(candidate.version, "agent-vault", "mcp");
  checkMcp(candidate.version, "agent-vault-mcp");
  console.log("PASS offline install, MCP config and both entry points", candidate.version, candidate.size, "bytes");

  const unasked = spawnSync(...command("agent-vault", "run", "--env", "FIXTURE=fixture", "--", process.execPath, "--version"), options);
  assert.equal(unasked.status, 1);
  assert.equal(unasked.stdout, "", "A command must not start without its key");
  assert.match(unasked.stderr, /No agent session has Vault open/);

  checkPlugin(candidate.version);
  console.log("PASS relocated Claude Code and Agent Plugins servers");

  // A synthetic predecessor exercises npm replacement and an existing family
  // index, without claiming compatibility with an unreleased older binary.
  const fixture = join(root, "fixture");
  mkdirSync(fixture);
  const previous = "0.0.0-smoke";
  writeFileSync(join(fixture, "package.json"), JSON.stringify({ name, version: previous }));
  npm("install", pack(fixture).path);
  assert.equal(manifest().version, previous);
  const metadata = JSON.stringify({
    version: 1, events: [], protection: { epoch: randomUUID(), minutes: 15 },
    items: [{ id: randomUUID(), slot: randomUUID(), alias: "fixture", provider: "generic",
      grantedAt: {}, updatedAt: new Date().toISOString() }],
  });
  writeFileSync(index, metadata, { mode: 0o600 });
  npm("install", candidate.path);
  assert.equal(manifest().version, candidate.version);
  checkMcp(candidate.version, "agent-vault-mcp");
  await checkUI();
  assert.equal(readFileSync(index, "utf8"), metadata);
  console.log("PASS synthetic upgrade, UI, session isolation and metadata preservation");
  if (locked) {
    execFileSync(...command("agent-vault", "lock"), options);
    const expected = JSON.parse(metadata);
    const actual = JSON.parse(readFileSync(index, "utf8"));
    assert.notEqual(actual.protection.epoch, expected.protection.epoch);
    expected.protection.epoch = actual.protection.epoch;
    assert.deepEqual(actual, expected, "Manual lock must only change the revocation marker");
    console.log("PASS locked metadata, write, MCP search and CLI lock");
  } else {
    console.log("SKIP device lock on " + process.platform);
  }
  const beforeRemoval = readFileSync(index, "utf8");
  npm("uninstall", name);
  for (const path of [installed, shim("agent-vault"), shim("agent-vault-mcp")]) assert(!existsSync(path));
  assert.equal(readFileSync(index, "utf8"), beforeRemoval);
  console.log("PASS uninstall preserves existing Vault index");
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
