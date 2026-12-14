#!/usr/bin/env python3
"""Exercise the real Codex TUI, using only a synthetic prompt and Harness Manager.

Run npm run build, then python3 scripts/verify-codex-ui.py < /path/to/local-url.txt.
Requires Codex, tmux, Node.js, zstd, and a local Chat Completions /v1 URL on stdin.
Only the initial tool choice goes to the model. Title and closing text are static.
The terminal is driven via keys, no API calls simulate user responses.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "qwen3.8-flash-next-iq3_xxs"
ROOT = pathlib.Path(__file__).resolve().parents[1]
BASE = ""
QUESTION = "Run manager_usage exactly once with interactive=true and no other arguments. Use only that tool. After receiving the result, stop."
state = {"model_calls": 0}


def note(*args):
    print(*args, flush=True)


class Relay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        try:
            self.handle_request_body()
        except Exception as error:
            note("request-error", type(error).__name__)
            self.send_error(400)

    def handle_request_body(self):
        if self.path not in ["/v1/responses", "/responses"]:
            return self.send_error(404)
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get("Content-Encoding") == "zstd":
            raw = subprocess.run(["zstd", "-dc"], input=raw, capture_output=True, check=True).stdout
        parsed = json.loads(raw)
        tools = parsed.get("tools", [])
        outputs = [
            m
            for m in parsed.get("input", [])
            if m.get("type") == "function_call_output" and m.get("call_id") == "call_probe"
        ]
        if outputs or not tools:
            if outputs:
                state["completed"] = len(outputs) == 1 and "declined" in json.dumps(outputs)
            item = {
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [{"type": "output_text", "text": "Test complete.", "annotations": []}],
            }
        else:
            if "call" not in state:
                namespace = next((t for t in tools if t.get("name") == "mcp__manager"), {})
                real = next(
                    (
                        t
                        for t in namespace.get("tools", tools)
                        if t.get("name") in ("manager_usage", "mcp__manager__manager_usage")
                    ),
                    None,
                )
                state["ns"] = namespace.get("name")
                if not real:
                    return self.send_error(400)
                if state["model_calls"] != 0:
                    return self.send_error(409)
                state["model_calls"] += 1
                payload = {
                    "model": MODEL,
                    "temperature": 0,
                    "max_tokens": 256,
                    "messages": [{"role": "user", "content": QUESTION}],
                    "tools": [
                        {
                            "type": "function",
                            "function": {
                                "name": real["name"],
                                "description": real["description"],
                                "parameters": real["parameters"],
                            },
                        }
                    ],
                }
                req = urllib.request.Request(
                    BASE + "/chat/completions",
                    data=json.dumps(payload).encode(),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(req, timeout=35) as response:
                    calls = json.load(response)["choices"][0]["message"]["tool_calls"]
                if len(calls) != 1 or calls[0]["type"] != "function":
                    return self.send_error(422)
                call = calls[0]["function"]
                arguments = json.loads(call["arguments"])
                if (
                    call["name"] != real["name"]
                    or not isinstance(arguments, dict)
                    or len(arguments) != 1
                    or arguments.get("interactive") is not True
                ):
                    return self.send_error(422)
                state["call"] = {"name": call["name"], "arguments": json.dumps(arguments)}
                note("validated", "manager_usage(interactive=true)")
            item = {
                "id": "fc_1",
                "type": "function_call",
                "call_id": "call_probe",
                "status": "completed",
                **state["call"],
            }
            if state["ns"]:
                item["namespace"] = state["ns"]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        def emit(event, **kw):
            self.wfile.write(
                ("event: " + event + "\ndata: " + json.dumps({"type": event, **kw}) + "\n\n").encode()
            )
            self.wfile.flush()

        rid = "resp_2" if outputs else "resp_1"
        emit(
            "response.created",
            response={"id": rid, "object": "response", "status": "in_progress", "output": []},
        )
        emit("response.output_item.added", output_index=0, item={**item, "status": "in_progress"})
        emit("response.output_item.done", output_index=0, item=item)
        emit(
            "response.completed",
            response={
                "id": rid,
                "object": "response",
                "status": "completed",
                "output": [item],
                "usage": {"input_tokens": 50, "output_tokens": 10, "total_tokens": 60},
            },
        )


def main():
    global BASE
    BASE = sys.stdin.readline().strip().rstrip("/")
    if not BASE.startswith(("http://", "https://")) or not (ROOT / "dist/cli.js").exists():
        raise SystemExit("Provide a local /v1 URL on stdin and build the checkout first.")
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(
        prefix="ac-codex-ui-", dir=pathlib.Path(tempfile.gettempdir()).resolve()
    ) as temp:
        home = pathlib.Path(temp)
        cwd = home / "project"
        cwd.mkdir()
        cfg = home / ".codex"
        cfg.mkdir()
        (cfg / "config.toml").write_text(
            f"""
model_provider = "synthetic"
model = "{MODEL}"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false
web_search = "disabled"
[model_providers.synthetic]
name = "Synthetic"
base_url = "http://127.0.0.1:{httpd.server_port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[features]
shell_tool = false
tool_search = false
[mcp_servers.manager]
command = "{shutil.which('node')}"
args = ["{ROOT}/dist/cli.js", "manager-mcp"]
enabled_tools = ["manager_usage"]
[projects."{cwd}"]
trust_level = "trusted"
"""
        )
        env = dict(
            HOME=temp,
            USERPROFILE=temp,
            CODEX_HOME=str(cfg),
            PATH=os.environ["PATH"],
            TERM="xterm-256color",
            LANG="en_US.UTF-8",
            TMPDIR=temp,
            AGENT_CONNECTOR_DATA_DIR=str(home / "data"),
            SHELL="/bin/sh",
        )

        def tmux(*args):
            return subprocess.run(
                ["tmux", "-S", str(home / "sock"), "-f", "/dev/null", *args],
                env=env,
                cwd=cwd,
                text=True,
                capture_output=True,
            )

        proc = tmux(
            "new-session",
            "-d",
            "-x",
            "150",
            "-y",
            "44",
            "-c",
            str(cwd),
            "--",
            shutil.which("codex"),
            "--no-daemon",
            QUESTION,
        )
        if proc.returncode:
            note("tmux error", proc.stderr[:120])
            return 1
        try:
            phase = 0
            for _ in range(190):
                time.sleep(0.25)
                screen = tmux("capture-pane", "-p").stdout
                brief = " ".join(re.sub("[^a-zA-Z0-9 .:?!()/=_>-]+", " ", screen).split())
                prompts = [
                    ("Choose a usage period Selection 1. Today 2. Last 7 days", "2", "Last 7 days"),
                    (
                        "Include the per-host breakdown and source status? Confirmation 1. No 2. Yes",
                        "1",
                        "No",
                    ),
                    (
                        "Read local usage for all hosts over 7 day(s) and send totals only to this agent? Approval 1. Deny 2. Approve once",
                        "1",
                        "Deny",
                    ),
                ]
                if phase < len(prompts) and "Server: manager" in brief and prompts[phase][0] in brief:
                    prompt, key, selected = prompts[phase]
                    if tmux("send-keys", key).returncode:
                        return 1
                    note("Rendered:", prompt, "→", selected)
                    phase += 1
                if state.get("completed") and phase == 3 and state["model_calls"] == 1:
                    note("PASS", MODEL, "Codex TUI → manager_usage → declined")
                    return 0
            note("FAIL terminal phase", phase, "model calls", state["model_calls"])
            return 1
        finally:
            tmux("kill-server")
            httpd.shutdown()


if __name__ == "__main__":
    sys.exit(main())
