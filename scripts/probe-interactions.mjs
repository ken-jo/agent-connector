#!/usr/bin/env node
// Offline by default. Only --local-model codex sends a synthetic tool prompt.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { register } from "tsx/esm/api";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(import.meta.url);
const json = JSON.stringify;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

// This subprocess only records the protocol version and two negotiated capability bits.
async function server(output) {
  register();
  const { serveStdio } = await import("../src/manager/stdio.ts");
  const { mcpInteractions } = await import("../src/sdk/interactions.ts");
  async function* readMessages() {
    for await (const line of createInterface({ input: process.stdin })) {
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg?.method === "initialize") {
        const { capabilities, protocolVersion } = msg.params ?? {};
        const elicitation = capabilities?.elicitation;
        const protocol = /^\d{4}-\d{2}-\d{2}$/.test(protocolVersion) ? protocolVersion : null;
        const form = object(elicitation) && (!Object.keys(elicitation).length || object(elicitation.form));
        const url = object(elicitation?.url);
        writeFileSync(output, json({ protocol, form, url }), { mode: 0o600 });
      }
      yield line + "\n";
    }
  }
  await serveStdio("interaction-check", [{
    name: "noop", description: "Synthetic interaction test. No side effects.",
    inputSchema: { type: "object", properties: {} },
    async run(_args, context) {
      const ui = mcpInteractions(context);
      const approval = await ui.approve("Probe approval");
      const selection = await ui.select("Probe choice", ["Alpha", "Beta"]);
      const confirmation = await ui.confirm("Probe confirmation");
      return { passed: approval.status === "declined" &&
        selection.status === "accepted" && selection.value === "Beta" &&
        confirmation.status === "cancelled" };
    },
  }], { input: Readable.from(readMessages()) });
}

const hosts = {
  "claude-code": ["claude", "mcp", "list"],
  codex: ["codex", "app-server"],
  omp: ["omp", "render-system", "--no-project", "--no-skills", "--no-rules", "--tool-prompts"],
  "copilot-cli": ["copilot", "mcp", "list", "--json"],
  "grok-build": ["grok", "mcp", "list-tools", "interaction-check"],
  "antigravity-cli": ["agy", "mcp", "list"],
};

function configure(id, home, cwd, output) {
  const put = (path, config) => {
    const dest = join(home, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, typeof config === "string" ? config : json(config));
  };
  const stdio = { command: process.execPath, args: [file, "--stub", output] };
  const config = { mcpServers: { "interaction-check": stdio } };
  const toml = '[mcp_servers.interaction-check]\ncommand = ' + json(stdio.command) + '\nargs = ' + json(stdio.args) + '\n';
  switch (id) {
    case "claude-code":
      put(".claude.json", { ...config, projects: { [cwd]: { hasTrustDialogAccepted: true } } });
      break;
    case "codex": put(".codex/config.toml", toml + '\n[projects.' + json(cwd) + ']\ntrust_level = "trusted"\n'); break;
    case "omp": put(".omp/agent/mcp.json", config); break;
    case "copilot-cli": put(".copilot/mcp-config.json", { mcpServers: { "interaction-check": { ...stdio, type:"local", tools:["*"] } } }); break;
    case "grok-build": put(".grok/config.toml", toml); break;
    case "antigravity-cli": put(".gemini/config/mcp_config.json", config); break;
  }
}

// Only the synthetic tool is exposed to the model. No arbitrary tool or arguments are forwarded.
async function modelChoice() {
  const base = readFileSync(0, "utf8").trim().replace(/\/$/, "");
  const model = "qwen3.8-flash-next-iq3_xxs";
  try {
    const response = await fetch(base + "/chat/completions", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer local-test" },
      body: json({
        model, temperature: 0, max_tokens: 256,
        messages: [{ role: "user", content: "Run the interaction test by calling noop exactly once with the empty JSON object. Do not provide any text." }],
        tools: [{ type: "function", function: {
          name: "noop", description: "Run a synthetic approval, selection, and confirmation test without side effects.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        } }],
      }),
    });
    if (!response.ok) throw Error();
    const calls = (await response.json()).choices?.[0]?.message?.tool_calls;
    if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.type !== "function" ||
        calls[0]?.function?.name !== "noop") throw Error();
    const args = JSON.parse(calls[0].function.arguments);
    if (!object(args) || Object.keys(args).length) throw Error();
    return { model, tool: calls[0].function.name, arguments: args };
  } catch { throw Error("Local inference failed or returned an unexpected tool call."); }
}

async function probe(id, choice) {
  const [command, ...args] = hosts[id];
  const home = mkdtempSync(join(realpathSync(tmpdir()), "ac-interaction-"));
  try {
    const cwd = join(home, "project");
    mkdirSync(cwd);
    const output = join(home, "result.json");
    const env = {
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), TMPDIR: home,
      CODEX_HOME: join(home, ".codex"), PI_CODING_AGENT_DIR: join(home, ".omp/agent"),
      PATH: process.env.PATH, TERM: "dumb", LANG: "en_US.UTF-8", CI: "true",
      DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const info = spawnSync(command, ["--version"], { env, cwd, encoding: "utf8", timeout: 5000 });
    if (info.error?.code === "ENOENT") return { host: id, version: null, protocol: null };
    const version = (info.stdout + info.stderr).match(/\b\d+\.\d+\.\d+(?:[-.][a-z0-9.]+)?\b/i)?.[0] ?? null;
    configure(id, home, cwd, output);
    let roundtrip = false;
    const prompts = ["Probe approval", "Probe choice", "Probe confirmation"];
    await new Promise(resolve => {
      const child = spawn(command, args, { env, cwd, stdio: ["pipe", id === "codex" ? "pipe" : "ignore", "ignore"] });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 12000);
      function done() { clearTimeout(timeout); resolve(); }
      child.once("close", done);
      child.once("error", done);
      child.stdin.on("error", () => {});
      if (id !== "codex") { child.stdin.end(); return; }
      const send = (method, params, id) => child.stdin.write(json({ jsonrpc:"2.0", method, params, id }) + "\n");
      let threadId;
      createInterface({input: child.stdout}).on("line", line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.method === "mcpServer/elicitation/request") {
          if (msg.params?.serverName !== "interaction-check" || msg.params?.threadId !== threadId) return;
          if (msg.params.mode !== "form" || msg.params.message !== prompts[0]) return;
          prompts.shift();
          const choice = { "Probe approval": "Deny", "Probe choice": "Beta" }[msg.params.message];
          const result = choice ? { action: "accept", content: { choice } } : { action: "cancel", content: null };
          child.stdin.write(json({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
        } else if (msg.id === 1 && msg.result) {
          send("initialized", {});
          send("thread/start", { cwd, ephemeral: true }, 2);
        } else if (msg.id === 2) {
          threadId = msg.result?.thread?.id;
          send("mcpServerStatus/list", { threadId }, 3);
        } else if (msg.id === 3 && threadId) {
          send("mcpServer/tool/call", { threadId, server:"interaction-check", tool: choice?.tool ?? "noop", arguments: choice?.arguments ?? {} }, 4);
        } else if (msg.id === 4 || msg.id === 3) {
          roundtrip = prompts.length === 0 && msg.result?.content?.[0]?.text === json({ passed: true });
          child.stdin.end();
        }
      });
      send("initialize", {clientInfo:{ name:"interaction-check", version:"1.0.0" }}, 1);
    });
    const result = existsSync(output) ? JSON.parse(readFileSync(output,"utf8")) : { protocol: null };
    return { host: id, version, ...result, ...(id === "codex" && { roundtrip }), ...(choice && { model: choice.model, validatedTool: choice.tool }) };
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 2 });
  }
}
if (process.argv[2] === "--stub") await server(process.argv[3]);
else {
  const modelMode = process.argv[2] === "--local-model";
  if (modelMode && (process.argv.length !== 4 || process.argv[3] !== "codex")) {
    throw Error("Use --local-model codex with the local endpoint supplied via stdin.");
  }
  const { tsImport } = await import("tsx/esm/api");
  const { featuredHostIds } = await tsImport("../site/src/featured-hosts.ts", import.meta.url);
  const ids = modelMode ? ["codex"] : process.argv.length > 2 ? process.argv.slice(2) : Object.keys(hosts);
  if (ids.some(id => !featuredHostIds.has(id) || !Object.hasOwn(hosts, id))) throw Error("Select a known host id.");
  for (const id of ids) {
    const report = await probe(id, modelMode ? await modelChoice() : undefined);
    console.log(json(report));
    if (id === "codex" && (modelMode || report.protocol) && !report.roundtrip) process.exitCode = 1;
  }
}
