#!/usr/bin/env node
// Local host smoke test. Requires the standalone build, Node 22+, and native
// OMP, Claude Code and Codex CLIs. No model provider or actual credentials.
// The localhost fixture requests only a read-only search of a new empty Vault.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";

const vault = fileURLToPath(new URL("../packages/agent-vault/dist/mcp.js", import.meta.url));
if (!existsSync(vault)) throw Error("Run npm run build:vault first");
const prompt = "Search Vault once for the public alias example. Stop when the tool returns.";
const json = JSON.stringify;
const input = { query: "example" };
const call = "call_example";
const locked = ["darwin", "win32"].includes(process.platform);

// The observer forwards the stdio stream as-is, recording only milestones.
// Nothing from the host prompt, local URLs or MCP payloads goes into the report.
const observer = `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [file, dir] = process.argv.slice(2);
const child = spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, AGENT_CONNECTOR_DATA_DIR: dir, AGENT_CONNECTOR_BROWSER:"never" } });
const requests = new Map();
const record = event => appendFileSync(dir + "/events", event + "\\n");
createInterface({ input: process.stdin }).on("line", line => {
  const msg = JSON.parse(line);
  requests.set(msg.id, msg.method === "tools/call" ? msg.params.name : msg.method);
});
createInterface({ input: child.stdout }).on("line", line => {
  const { id, result } = JSON.parse(line);
  if (requests.get(id) === "tools/list" && result?.tools?.length === 9 &&
      result.tools.some(t => t.name === "vault_request_program") &&
      result.tools.some(t => t.name === "vault_search") &&
      result.tools.some(t => t.name === "vault_request_authentication")) record("listed");
  if (requests.get(id) === "vault_search") {
    if (result?.isError && /Vault locked/.test(result.content[0].text)) record("locked");
    if (!result?.isError && result?.content[0].text === "[]") record("empty");
  }
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
`;

function responses(tool, namespace) {
  const item = tool ? { type: "function_call", name: tool, arguments: json(input), namespace,
    id: "fc_probe", call_id: call, status: "completed" }
    : { type: "message", id: "msg_probe", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "Done", annotations: [] }] };
  const response = { id: tool ? "resp_call" : "resp_final", object: "response" };
  return [
    ["response.created", { response: { ...response, status: "in_progress", output: [] } }],
    ["response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress" } }],
    ["response.output_item.done", { output_index: 0, item }],
    ["response.completed", { response: { ...response, status: "completed", output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }],
  ];
}

function messages(model, tool) {
  const block = tool ? { type: "tool_use", id: call, name: tool, input } : { type: "text", text: "Done" };
  const stop_reason = tool ? "tool_use" : "end_turn";
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: "msg_probe", type: "message", role: "assistant", content: [], model, stop_reason: null,
    stop_sequence: null, usage };
  return [
    ["message_start", { message }],
    ["content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } }],
    ["content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: json(input) }
      : { type: "text_delta", text: block.text } }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason, stop_sequence: null }, usage }],
    ["message_stop", {}],
  ];
}

function completions(model, tool) {
  const args = tool === "bash" ? { command: "mcp__vault_search --query example" } : input;
  const delta = tool ? { tool_calls: [{ index: 0, id: call, type: "function",
    function: { name: tool, arguments: json(args) } }] } : { content: "Done" };
  return [{ role: "assistant", ...delta }, {}].map((part, i) => "data: " + json({
    id: "chatcmpl_probe", object: "chat.completion.chunk", created: 1700000000, model,
    choices: [{ index: 0, delta: part, finish_reason: i ? tool ? "tool_calls" : "stop" : null }],
  }) + "\n\n").join("") + "data: [DONE]\n\n";
}

function fixture(state) {
  return createServer(async (req, res) => {
    try {
      const route = req.url.split("?")[0];
      if (req.method !== "POST" || !["/v1/messages", "/v1/responses", "/v1/chat/completions"].includes(route)) {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const body = JSON.parse(req.headers["content-encoding"] === "zstd" ? zlib.zstdDecompressSync(raw) : raw);
      const tools = body.tools ?? [];
      const returns = [...(body.messages ?? []), ...(body.input ?? [])].filter(m =>
        m.role === "tool" || m.type === "function_call_output" ||
        (Array.isArray(m.content) && m.content.some(c => c.type === "tool_result")));
      if (state.requested && returns.some(m => /Vault locked/i.test(json(m)))) state.lockSeenByHost = true;
      const namespace = tools.find(t => t.tools?.some(tool => tool.name === "vault_search"));
      const name = (namespace?.tools ?? tools).map(t => t.name ?? t.function?.name)
        .find(n => n === "vault_search" || n?.endsWith("__vault_search"));
      // OMP 19 exposes MCP helpers through its tool prelude.
      const helper = state.host === "omp" && tools.some(t => t.function?.name === "bash") &&
        tools.some(t => t.function?.name === "eval" && t.function.description?.includes("mcp__vault_search"));
      const tool = state.requested ? undefined : name ?? (helper ? "bash" : undefined);
      state.requested ||= !!tool;
      state.requests++;
      if (state.requests > 18) return res.writeHead(400).end();
      const payload = route.endsWith("/chat/completions") ? completions(body.model, tool) :
        (route.endsWith("/responses") ? responses(tool, namespace?.name) : messages(body.model, tool))
          .map(([type, data]) => "event: " + type + "\ndata: " + json({ type, ...data }) + "\n\n").join("");
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }).end(payload);
    } catch { res.writeHead(400).end(); }
  });
}

function launch(bin, args, env, cwd) {
  return new Promise(resolve => {
    const proc = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 35000 });
    proc.stdout.resume();
    proc.stderr.resume();
    proc.on("error", () => resolve("unavailable"));
    proc.on("close", (code, signal) => resolve(signal || code));
  });
}

async function verify(bin) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "vault-host-")));
  const cwd = join(home, "workspace"), data = join(home, "data"), observerPath = join(home, "observe.mjs");
  const state = { host: bin, requests: 0, requested: false, lockSeenByHost: false };
  const server = fixture(state);
  try {
    for (const path of [cwd, data, join(home, ".codex"), join(home, ".omp/agent")]) mkdirSync(path, { recursive: true });
    writeFileSync(observerPath, observer);
    await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const env = {
      PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home, LANG: "en_US.UTF-8",
      TERM: "dumb", SHELL: "/bin/sh", AGENT_CONNECTOR_DATA_DIR: data, AGENT_CONNECTOR_BROWSER: "never",
      NO_PROXY: "localhost,127.0.0.1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1",
    };
    const entry = { command: process.execPath, args: [observerPath, vault, data] };
    const config = { mcpServers: { vault: entry } };
    let args;
    if (bin === "claude") {
      Object.assign(env, { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "local-test", DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false", CLAUDE_CONFIG_DIR: join(home, ".claude") });
      args = ["--bare", "--model", "claude-sonnet-4-6", "--strict-mcp-config", "--mcp-config", json(config),
        "--setting-sources", "user", "--tools", "", "--allowedTools", "mcp__vault__vault_search",
        "--no-session-persistence", "-p", prompt];
    } else if (bin === "codex") {
      env.CODEX_HOME = join(home, ".codex");
      writeFileSync(join(env.CODEX_HOME, "config.toml"), `
model_provider = "synthetic"
model = "gpt-5.2"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false
web_search = "disabled"
[model_providers.synthetic]
name = "Synthetic"
base_url = "${base}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[features]
shell_tool = false
tool_search = false
[mcp_servers.vault]
command = ${json(entry.command)}
args = ${json(entry.args)}
enabled_tools = ["vault_search"]
`);
      args = ["exec", "--ephemeral", "--skip-git-repo-check", prompt];
    } else {
      env.OMP_CODING_AGENT_DIR = env.PI_CODING_AGENT_DIR = join(home, ".omp/agent");
      writeFileSync(join(env.OMP_CODING_AGENT_DIR, "mcp.json"), json(config));
      writeFileSync(join(env.OMP_CODING_AGENT_DIR, "config.yml"), "mcp:\n  shared: false\n  startupTimeoutMs: 5000\n");
      writeFileSync(join(env.OMP_CODING_AGENT_DIR, "models.json"), json({ providers: { mock: {
        baseUrl: base + "/v1", api: "openai-completions", apiKey: "local-test",
        models: [{ id: "local-probe", name: "Local probe", contextWindow: 131072, maxTokens: 4096 }],
      } } }));
      args = ["--no-session", "--no-extensions", "--no-skills", "--offline", "--no-rules", "--no-title",
        "--no-lsp", "--no-pty", "--no-context-files", "--only-mcp", "vault", "--model", "mock/local-probe",
        "-p", prompt];
    }
    state.exit = await launch(bin, args, env, cwd);
    const events = existsSync(join(data, "events")) ? readFileSync(join(data, "events"), "utf8").split("\n") : [];
    state.listed = events.includes("listed");
    state.search = events.includes("locked") ? "locked" : events.includes("empty") ? "empty" : "unverified";
    console.log(json(state));
    if (!state.listed || !state.requested || state.exit !== 0 ||
        (locked ? state.search !== "locked" || !state.lockSeenByHost : state.search !== "empty")) process.exitCode = 1;
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}
await Promise.all(["codex", "claude", "omp"].map(verify));
