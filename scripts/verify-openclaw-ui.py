"""Trace native OpenClaw local agent MCP forms without recording prompts or model output.

Run after building the checkout. Use --openclaw /path/to/openclaw --relay-file /path/to/local-url.
A headless failure verifies the request path only. It does not verify a rendered user interface.
"""
import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
# Share the loopback-only relay, model, and five-request budget with the OpenCode check.
SHARED = runpy.run_path(str(ROOT / "scripts/verify-opencode-ui.py"))
MODEL = SHARED["MODEL"]
PROMPT = (
    'Call the ac__manager_usage tool exactly once, with only {"interactive":true}. '
    'Wait for its result. Answer only with the returned status. Do not use other tools.'
)
# Forward JSON-RPC unchanged and record fixed event names only.
TRACE = r"""
import {spawn} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const child = spawn(process.execPath, [process.argv[2], 'manager-mcp'], {stdio: ['pipe','pipe','ignore']});
const record = event => appendFileSync(process.argv[3], event + '\n');
let toolId, formId;
for (const [input, output, host] of [[process.stdin, child.stdin, true], [child.stdout, process.stdout, false]]) {
  const lines = createInterface({input});
  lines.on('line', line => {
    const {id, method, params, result, error} = JSON.parse(line);
    if (host && method === 'initialize' && params.capabilities?.elicitation?.form) record('form_declared');
    if (host && method === 'tools/call' && params.name === 'manager_usage' && params.arguments?.interactive === true) {
      toolId = id;
      record('interactive_call');
    }
    if (!host && method === 'elicitation/create' && toolId !== undefined) {
      formId = id;
      record('form_requested');
    }
    if (host && id !== undefined && id === formId && !method) {
      record('form_reply');
      if (error) record('form_error');
      if (['accept','cancel','decline'].includes(result?.action)) record('form_' + result.action);
    }
    if (!host && id !== undefined && id === toolId && !method) {
      record('manager_reply');
      const text = result?.content?.[0]?.text;
      if (text && !result.isError) {
        const {status} = JSON.parse(text);
        if (['failed','cancelled','declined','unavailable','unsupported'].includes(status)) record('manager_' + status);
      }
    }
    output.write(line + '\n');
  });
  lines.on('close', () => output.end());
}
"""


def check(binary, home, port, evidence):
    state = home / ".openclaw"
    work = home / "workspace"
    state.mkdir()
    work.mkdir()
    wrapper = home / "trace.mjs"
    wrapper.write_text(TRACE)
    events = home / "events"
    config = state / "openclaw.json"
    settings = {
        "models": {"mode": "replace", "providers": {"localtest": {
            "baseUrl": f"http://127.0.0.1:{port}/v1", "api": "openai-completions", "apiKey": "local-test",
            "models": [{"id": MODEL, "name": "Test model", "contextWindow": 131072, "maxTokens": 2048}],
        }}},
        "agents": {"defaults": {
            "workspace": str(work), "model": {"primary": "localtest/" + MODEL}, "skipBootstrap": True,
        }},
        "mcp": {"apps": {"enabled": True}, "servers": {"ac": {
            "command": shutil.which("node"), "args": [str(wrapper), str(ROOT / "dist/cli.js"), str(events)],
        }}},
        "tools": {"allow": ["ac__manager_usage", "manager_usage", "ac_manager_usage"]},
        "logging": {"level": "silent", "file": str(home / "event.log")},
    }
    config.write_text(json.dumps(settings))
    config.chmod(0o600)
    env = dict(HOME=str(home), USERPROFILE=str(home), OPENCLAW_HOME=str(home),
               OPENCLAW_CONFIG_PATH=str(config), OPENCLAW_STATE_DIR=str(state), OPENCLAW_SKIP_CHANNELS="1",
               XDG_CONFIG_HOME=str(home / ".config"), AGENT_CONNECTOR_DATA_DIR=str(home / "data"),
               PATH=os.environ["PATH"], TMPDIR=str(home))
    cmd = [binary, "agent", "--local", "--agent", "main", "--timeout", "50", "--json", "--message", PROMPT]
    try:
        result = subprocess.run(cmd, timeout=80, env=env, cwd=work, capture_output=True, stdin=subprocess.DEVNULL)
        evidence["agent_exit"] = result.returncode
    except subprocess.TimeoutExpired:
        evidence["timeout"] = True
    if events.exists():
        evidence.update({event: True for event in events.read_text().splitlines()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--openclaw", required=True, type=Path)
    parser.add_argument("--relay-file", required=True, type=Path)
    args = parser.parse_args()
    if not shutil.which("node") or not (ROOT / "dist/cli.js").is_file():
        parser.error("Node and a built dist/cli.js are required")
    evidence = {"requests": 0}
    relay = SHARED["gateway"](args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-openclaw-") as home:
            check(args.openclaw.absolute(), Path(home), relay.server_port, evidence)
    finally:
        relay.shutdown()
        relay.server_close()
    required = ("model_tool", "form_declared", "interactive_call", "form_requested", "form_reply", "manager_reply")
    evidence["transport_verified"] = evidence.get("agent_exit") == 0 and all(evidence.get(k) for k in required)
    evidence["rendered_ui_verified"] = False
    print(json.dumps(evidence, sort_keys=True))
    return 0 if evidence["transport_verified"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
