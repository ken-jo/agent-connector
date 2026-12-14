#!/usr/bin/env python3
"""Grok Build TUI smoke. Pass a loopback OpenAI-compatible /v1 URL on stdin.

Only the synthetic prompt and Grok's use_tool schema reach the model. Replay
only a validated manager_usage(interactive=true) call against an empty HOME.
"""
import fcntl
import http.client
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import sys
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MODEL = "qwen3.8-flash-next-iq3_xxs"
ROOT = Path(__file__).resolve().parents[1]
CALL = {"tool_name": "ac__manager_usage", "tool_input": {"interactive": True}}
PROMPT = ('Call only use_tool with the following JSON arguments exactly once. '
          'Never run any other actions. ' + json.dumps(CALL))
state = {"requests": 0}


class Relay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, kind, data):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.respond("application/json", json.dumps({
            "object": "list", "data": [{"id": MODEL, "object": "model", "owned_by": "local"}],
        }).encode())

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        try:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if body.get("model") != MODEL:
                return self.send_error(400)
            if state["requests"]:
                state["declined"] = state.get("declined", False) or any("declined" in str(m.get("content"))
                                        for m in body["messages"] if m["role"] == "tool")
                return self.stream({"content": "Test complete."}, "stop")
            tool = next(t for t in body["tools"] if t.get("function", {}).get("name") == "use_tool")
            state["requests"] += 1
            payload = {"model": MODEL, "temperature": 0, "max_tokens": 512,
                       "messages": [{"role": "user", "content": PROMPT}], "tools": [tool]}
            client = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=40)
            try:
                client.request("POST", endpoint.path.rstrip("/") + "/chat/completions", json.dumps(payload),
                               {"Content-Type": "application/json", "Authorization": "Bearer local-test"})
                result = client.getresponse()
                state["http"] = result.status
                calls = json.load(result)["choices"][0]["message"]["tool_calls"]
            finally:
                client.close()
            if len(calls) != 1 or calls[0]["function"]["name"] != "use_tool":
                return self.send_error(400)
            args = json.loads(calls[0]["function"]["arguments"])
            if args != CALL or args["tool_input"]["interactive"] is not True:
                return self.send_error(400)
            state["validated"] = True
            self.stream({"tool_calls": [{"index": 0, "id": "call_ac", "type": "function",
                                         "function": {"name": "use_tool", "arguments": json.dumps(CALL)}}]}, "tool_calls")
        except Exception as error:
            state["error"] = type(error).__name__
            self.send_error(400)

    def stream(self, delta, finish):
        data = ""
        for fields, reason in [({"role": "assistant"}, None), (delta, None), ({}, finish)]:
            chunk = {"id": "chatcmpl-test", "object": "chat.completion.chunk", "model": MODEL,
                     "created": int(time.time()), "choices": [{"index": 0, "delta": fields, "finish_reason": reason}]}
            data += "data: " + json.dumps(chunk) + "\n\n"
        self.respond("text/event-stream", (data + "data: [DONE]\n\n").encode())


def check(home, base):
    work = home / "workspace"
    work.mkdir()
    g = home / ".grok"
    g.mkdir()
    audit = home / "flags"
    # Observe only public feature flags, tool names and the final status.
    proxy = home / "observer.py"
    proxy.write_text('''import sys, subprocess, json, threading
from pathlib import Path
child = subprocess.Popen(sys.argv[2:], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
def pump(stream, out):
    for line in stream:
        msg = json.loads(line)
        method = msg.get("method")
        params = msg.get("params", {})
        flag = None
        if method == "initialize":
            el = params.get("capabilities", {}).get("elicitation")
            flag = "form" if isinstance(el,dict) and (not el or "form" in el) else "no_form"
        if method == "tools/call":
            if params.get("name") != "manager_usage" or params.get("arguments") != {"interactive": True}:
                return
            flag = "manager_usage"
        if method == "elicitation/create": flag = "elicited"
        for status in ("unsupported", "unavailable", "declined", "cancelled"):
            if status in str(msg.get("result",{}).get("content","")): flag = status
        if flag:
            with Path(sys.argv[1]).open("a") as f: print(flag,file=f)
        out.write(line)
        out.flush()
threading.Thread(target=pump,args=(child.stdout,sys.stdout.buffer),daemon=True).start()
pump(sys.stdin.buffer,child.stdin)
child.stdin.close()
child.wait()
''')
    args = [str(proxy), str(audit), shutil.which("node"), str(ROOT / "dist/cli.js"), "manager-mcp"]
    (g / "config.toml").write_text(f'''[model.localqa]
model = "{MODEL}"
name = "Local QA"
env_key = "LOCAL_QA"
base_url = "{base}/v1"
api_backend = "chat_completions"
context_window = 65536
max_retries = 0
[mcp_servers.ac]
command = {json.dumps(sys.executable)}
args = {json.dumps(args)}
''')
    env = dict(HOME=str(home), USERPROFILE=str(home), PATH=os.environ["PATH"], TERM="xterm-256color",
               LANG="en_US.UTF-8", XDG_CONFIG_HOME=str(home / ".config"), XDG_CACHE_HOME=str(home / ".cache"),
               AGENT_CONNECTOR_DATA_DIR=str(home / "data"), GROK_HOME=str(g), LOCAL_QA="local-test",
               GROK_XAI_API_BASE_URL=base + "/v1", GROK_MODELS_BASE_URL=base + "/v1",
               GROK_MODELS_LIST_URL=base + "/v1/models", XAI_API_KEY="local-test",
               NO_PROXY="127.0.0.1,localhost", HTTPS_PROXY="http://127.0.0.1:1", HTTP_PROXY="http://127.0.0.1:1")
    pid, fd = pty.fork()
    if not pid:
        os.chdir(work)
        os.execve(shutil.which("grok"), ["grok", "--model", "localqa", "--disable-web-search", "--no-memory",
                                         "--no-subagents", "--max-turns", "2", "--no-alt-screen"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 38, 124, 0, 0))

    def read(seconds):
        buf = b""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if not select.select([fd], [], [], .1)[0]:
                continue
            try:
                packet = os.read(fd, 65536)
            except OSError:
                break
            if not packet:
                break
            if b"\x1b[6n" in packet:
                os.write(fd, b"\x1b[1;1R")
            buf += packet
        text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", buf.decode("utf8", "ignore"))
        return re.sub(r"\s+", " ", text)

    try:
        state["ready"] = "Local QA" in read(4)
        if not state["ready"]:
            return
        os.write(fd, PROMPT.encode())
        time.sleep(.35)
        os.write(fd, b"\r")
        text = ""
        for n in range(50):
            text = (text + read(1))[-5000:]
            state["flags"] = audit.read_text().splitlines() if audit.exists() else []
            if (state.get("validated") and not state.get("operation_prompt")
                    and "Allow (Ac) Manager Usage?" in text and '"interactive": true' in text
                    and "(●) Yes ┃" in text):
                os.write(fd, b"\r")
                state["operation_prompt"] = True
                text = ""
            if "Choose a usage period" in text and "Selection" in text:
                state["selection"] = True
                for phase in ("confirmation", "approval"):
                    # Toggle the first enum value, move to Accept, then submit.
                    # The first selections are Today and No. Never accept the approval.
                    for key in (b"\r", b"\t", b"\r"):
                        os.write(fd, key)
                        time.sleep(.25)
                    text = read(1.5)
                    state[phase] = phase.title() in text
                    if not state[phase]:
                        break
                os.write(fd, b"d")
                read(1.5)
                break
            if state.get("error") or state.get("declined") or "unsupported" in state["flags"]:
                break
            if n >= 14 and (not state["requests"] or state.get("validated")):
                break
        state["flags"] = audit.read_text().splitlines() if audit.exists() else []
    finally:
        try:
            os.killpg(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.close(fd)
        time.sleep(.5)


if __name__ == "__main__":
    endpoint = urlsplit(sys.stdin.readline().strip())
    if endpoint.scheme != "http" or endpoint.hostname not in ("127.0.0.1", "localhost") or endpoint.query:
        raise SystemExit("Supply a loopback relay URL on stdin.")
    server = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp), "http://127.0.0.1:" + str(server.server_port))
    server.shutdown()
    print(json.dumps(state))
