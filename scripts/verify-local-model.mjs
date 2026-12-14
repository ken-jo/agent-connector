// Model-driven MCP contract check. The client below substitutes for each native
// app. It consumes only the configuration created in a new isolated HOME.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const cli = fileURLToPath(new URL("dist/cli.js", root));
const echo = fileURLToPath(new URL("scripts/verify-mcp-echo-server.mjs", root));
const model = process.env.AC_MODEL_ID || "qwen3.8-flash-next-iq3_xxs";
const base = process.env.AC_MODEL_BASE_URL?.replace(/\/+$/, "");
assert(base, "AC_MODEL_BASE_URL must specify the OpenAI-compatible /v1 endpoint");
const key = process.env.AC_MODEL_KEY_FILE
  ? readFileSync(process.env.AC_MODEL_KEY_FILE, "utf8").trim()
  : process.env.AC_MODEL_API_KEY;
const home = realpathSync(mkdtempSync(join(tmpdir(), "ac-model-")));
const appData = join(home, "AppData", "Roaming");
const config = process.platform === "darwin" ? join(home, "Library", "Application Support")
  : process.platform === "win32" ? appData : join(home, ".config");
const profile = join(config, "Google", "AndroidStudio2026.1");
const hosts = {
  cursor: join(home, ".cursor/mcp.json"),
  "vscode-copilot": join(home, ".vscode/mcp.json"),
  kilo: join(home, ".config/kilo/kilo.json"),
  warp: join(home, ".warp/.mcp.json"),
  nemoclaw: join(home, ".openclaw/openclaw.json"),
  zed: join(home, ".config/zed/settings.json"),
  antigravity: join(home, ".gemini/antigravity/mcp_config.json"),
  kiro: join(home, ".kiro/settings/mcp.json"),
  droid: join(home, ".factory/mcp.json"),
  openhands: join(home, ".openhands/mcp.json"),
  trae: join(home, ".trae/mcp.json"),
  amp: join(home, ".config/amp/settings.json"),
  codebuff: join(home, ".agents/mcp.json"),
  mux: join(home, ".xum/mcp.jsonc"),
  "amazon-q": join(home, ".aws/amazonq/mcp.json"),
  windsurf: join(home, ".codeium/windsurf/mcp_config.json"),
  devin: join(home, ".config/devin/config.json"),
  junie: join(home, ".junie/mcp/mcp.json"),
  auggie: join(home, ".augment", "settings.json"),
  "qoder-cli": join(home, ".qoder", "settings.json"),
  "lm-studio": join(home, ".lmstudio", "mcp.json"),
  "claude-desktop": join(config, "Claude", "claude_desktop_config.json"),
  "visual-studio-copilot": join(home, ".mcp.json"),
  "android-studio": join(profile, "mcp.json"),
};
const env = {
  PATH: process.env.PATH, HOME: home, USERPROFILE: home, APPDATA: appData,
  LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, ".config"),
  AGENT_CONNECTOR_DATA_DIR: join(home, "data"), AC_TOOL_MARK_DIR: home,
  ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }),
};

function requestModel(input) {
  return fetch(base + "/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: { "Content-Type": "application/json", ...(key && { Authorization: "Bearer " + key }) },
    body: JSON.stringify(input),
  });
}

async function complete(messages, tools) {
  const response = await requestModel({ model, temperature: 0, max_tokens: 1500, messages, tools });
  assert(response.ok, "Model HTTP " + response.status);
  return (await response.json()).choices[0].message;
}

// Requests are sequential. Never execute a command supplied by the model.
function stdio({ command, args }) {
  const child = spawn(command, args, { env, cwd: home, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  return {
    async send(msg) {
      const pending = msg.id == null ? null : once(lines, "line", { signal: AbortSignal.timeout(15000) });
      child.stdin.write(JSON.stringify(msg) + "\n");
      return pending ? JSON.parse((await pending)[0]) : null;
    },
    close() { child.stdin.end(); lines.close(); child.kill(); },
  };
}

// Real loopback Streamable HTTP exchange for the remote-only IDE. Forward JSON-RPC
// to the same echo fixture so the server-side call marker is checked identically.
async function httpBridge() {
  const echoServer = stdio({ command: process.execPath, args: [echo] });
  const http = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const result = await echoServer.send(JSON.parse(body));
      if (!result) return res.writeHead(202).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
    } catch { res.writeHead(500).end(); }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const url = "http://127.0.0.1:" + http.address().port + "/mcp";
  return {
    url,
    async send(msg) {
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(msg), signal: AbortSignal.timeout(20000),
      });
      assert(response.ok);
      return response.status === 202 ? null : response.json();
    },
    close() { http.close(); http.closeAllConnections(); echoServer.close(); },
  };
}

async function exercise(host, connection) {
  let id = 0;
  async function rpc(method, params) {
    const reply = await connection.send({ jsonrpc: "2.0", id: ++id, method, params });
    assert.equal(reply.id, id);
    assert(!reply.error, method + " failed");
    return reply.result;
  }
  const hello = await rpc("initialize", {
    protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "ac-local", version: "1" },
  });
  assert.equal(hello.serverInfo.name, "ac-verify-echo");
  await connection.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const { tools } = await rpc("tools/list", {});
  const nonce = randomBytes(8).toString("hex");
  const messages = [{ role: "user", content: 'Use ac_echo once with text "' + nonce + '". Return only its exact result.' }];
  const turn = await complete(messages, tools.map(t => ({
    type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema },
  })));
  assert.equal(turn.tool_calls?.length, 1);
  const [call] = turn.tool_calls;
  assert.equal(call.function.name, "ac_echo");
  const args = JSON.parse(call.function.arguments);
  assert.deepEqual(args, { text: nonce });
  const result = await rpc("tools/call", { name: call.function.name, arguments: args });
  const content = result.content[0].text;
  assert.equal(content, "AC_ECHO_MARKER:" + nonce);
  const log = readFileSync(join(home, "tool-calls.log"), "utf8").trim().split("\n");
  assert.equal(JSON.parse(log.at(-1)).text, nonce);
  const final = await complete([...messages, { role: "assistant", content: turn.content, tool_calls: turn.tool_calls },
    { role: "tool", tool_call_id: call.id, content }]);
  assert(final.content?.includes(content), "Missing tool result in model reply");
  return { tool: call.function.name, result: content };
}

const skills = {
  pi: join(home, ".pi/agent/skills/ac-probe/SKILL.md"),
  "jetbrains-copilot": join(home, ".github/skills/ac-probe/SKILL.md"),
};

function serverEntry(host, settings) {
  const tables = {
    "vscode-copilot": settings.servers, "visual-studio-copilot": settings.servers,
    mux: settings.servers, kilo: settings.mcp, nemoclaw: settings.mcp?.servers,
    zed: settings.context_servers, amp: settings["amp.mcpServers"],
  };
  return (Object.hasOwn(tables, host) ? tables[host] : settings.mcpServers)?.["ac-local"];
}

async function checkServer(host, path, bridge) {
  const entry = serverEntry(host, JSON.parse(readFileSync(path, "utf8")));
  assert(entry, "Missing installed MCP entry");
  if (host === "android-studio") {
    assert.equal(entry.httpUrl, bridge.url);
    return exercise(host, bridge);
  }
  // Validate host-specific representations independently. Never invoke a shell.
  const expected = [process.execPath, echo];
  if (host === "mux") {
    assert.equal(entry, expected.map(t => /\s/.test(t) ? '"' + t + '"' : t).join(" "));
  } else if (host === "kilo") {
    assert.equal(entry.type, "local");
    assert.deepEqual(entry.command, expected);
  } else {
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args, [echo]);
  }
  const connection = stdio({ command: process.execPath, args: [echo] });
  try { return await exercise(host, connection); } finally { connection.close(); }
}

// Optional Pi CLI lane. Only this parent process holds provider credentials.
async function checkPi(token) {
  const relay = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/chat/completions");
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      assert.equal(input.model, model);
      assert(JSON.stringify(input.messages).includes(token));
      const response = await requestModel(input);
      res.writeHead(response.status, { "content-type": "text/event-stream" });
      for await (const chunk of response.body) res.write(chunk);
      res.end();
    } catch { res.writeHead(502).end(); }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const file = join(home, ".pi/agent/models.json");
  try {
    writeFileSync(file, JSON.stringify({ providers: { local: {
      baseUrl: "http://127.0.0.1:" + relay.address().port + "/v1", api: "openai-completions",
      apiKey: "local-test", models: [{ id: model }],
    } } }));
    const child = spawn(process.env.AC_PI_BIN, ["--offline", "--no-session", "--no-tools",
      "--provider", "local", "--model", model, "-p", "/skill:ac-probe"],
      { env, cwd: home, timeout: 75000, stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    const [status] = await once(child, "close");
    assert.equal(status, 0);
    assert.equal(text.trim(), token);
  } finally {
    relay.close();
    relay.closeAllConnections();
    rmSync(file, { force: true });
  }
}

const fixture = join(home, "probe.mjs");
async function verify(host, bridge) {
  const path = skills[host] ?? hosts[host];
  const scope = host === "jetbrains-copilot" ? "project" : "user";
  const token = "SKILL_" + randomBytes(8).toString("hex");
  const connector = {
    id: "ac-local", displayName: "Local verification", version: "1.0.0",
    telemetry: { enabled: false },
    ...(skills[host]
      ? { skills: [{ name: "ac-probe", description: "Check the installation", body: "Reply with exactly " + token }] }
      : { server: host === "android-studio"
        ? { transport: "http", url: bridge.url }
        : { transport: "stdio", command: process.execPath, args: [echo] } }),
  };
  const sdk = new URL("dist/sdk/index.js", root).href;
  writeFileSync(fixture, 'import {defineConnector} from ' + JSON.stringify(sdk)
    + '; export default defineConnector(' + JSON.stringify(connector) + ');');
  function run(verb) {
    execFileSync(process.execPath, [cli, verb, "--connector", fixture, "--scope", scope,
      "--targets", host, "--project", home], { cwd: home, env, timeout: 30000 });
  }
  let evidence;
  run("install");
  try {
    run("doctor");
    if (skills[host]) {
      const skill = readFileSync(path, "utf8");
      assert(skill.includes(token));
      const reply = await complete([{ role: "user", content: "Follow this installed skill.\n" + skill }]);
      assert.equal(reply.content.trim(), token);
      const nativeApp = host === "pi" && Boolean(process.env.AC_PI_BIN);
      if (nativeApp) await checkPi(token);
      evidence = { skill: "ac-probe", result: token, nativeApp };
    } else {
      evidence = await checkServer(host, path, bridge);
    }
  } finally { run("uninstall"); }
  if (skills[host]) assert(!existsSync(path));
  else if (existsSync(path)) assert.equal(serverEntry(host, JSON.parse(readFileSync(path, "utf8"))), undefined);
  console.log(JSON.stringify({ host, scope, model, nativeApp: false, ...evidence }));
}

let bridge;
try {
  const selected = process.argv.slice(2);
  const { tsImport } = await import("tsx/esm/api");
  const { featuredHostIds } = await tsImport("../site/src/featured-hosts.ts", import.meta.url);
  const all = Object.keys({ ...hosts, ...skills }).filter(id => featuredHostIds.has(id));
  assert(selected.every(host => all.includes(host)), "Unknown verification target");
  if (!selected.length || selected.includes("android-studio")) {
    mkdirSync(profile, { recursive: true });
    bridge = await httpBridge();
  }
  for (const host of selected.length ? new Set(selected) : all) {
    try { await verify(host, bridge); }
    catch (err) {
      process.exitCode = 1;
      console.error(host, err.message);
      if (/Model HTTP (401|403|429)/.test(err.message)) break;
    }
  }
} finally {
  bridge?.close();
  rmSync(home, { recursive: true, force: true });
}
