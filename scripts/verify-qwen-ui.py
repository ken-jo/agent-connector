#!/usr/bin/env python3
"""Run Qwen Code against a local relay. Record only capability and UI evidence."""
import argparse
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
import subprocess
import sys
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MODEL = "qwen3.8-flash-next-iq3_xxs"
ROOT = Path(__file__).resolve().parents[1]
PROMPT = ('Use the manager_usage MCP tool exactly once, with only the argument '
          '{"interactive":true}. Do not set days or host. Use no other tools. '
          'Return just the tool status, without retrying.')


def bridge(path):
    """Pass stdio to the checkout, recording only fixed flags from protocol messages."""
    child = subprocess.Popen([shutil.which("node"), ROOT / "dist/cli.js", "manager-mcp"],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def forward(stream, target, incoming):
        for line in stream:
            message = json.loads(line)
            method = message.get("method")
            params = message.get("params") or {}
            flags = []
            if incoming and method == "initialize":
                capabilities = params.get("capabilities", {})
                key = capabilities.get("elicitation")
                flags.append("form" if isinstance(key, dict) and (not key or "form" in key) else "no_form")
            if incoming and method == "tools/call" and params.get("name") == "manager_usage":
                flags.append("interactive_call" if params.get("arguments", {}).get("interactive") is True else "wrong_arguments")
            if not incoming and method == "elicitation/create":
                flags.append("form_requested")
            if not incoming:
                for content in (message.get("result") or {}).get("content", []):
                    try:
                        status = json.loads(content["text"]).get("status")
                        if status in {"unavailable", "cancelled", "failed", "declined"}:
                            flags.append(status)
                    except (ValueError, AttributeError, KeyError):
                        pass
            if flags:
                with path.open("a") as output:
                    output.write("\n".join(flags) + "\n")
            target.write(line)
            target.flush()

    threading.Thread(target=forward, args=(child.stdout, sys.stdout.buffer, False), daemon=True).start()
    try:
        forward(sys.stdin.buffer, child.stdin, True)
    finally:
        child.stdin.close()
        child.wait(timeout=3)


def gateway(relay, state):
    """Offer the model a single read-only MCP tool. Never forward other actions."""
    remote = urlsplit(relay)
    if remote.scheme != "http" or remote.hostname != "127.0.0.1" or remote.username or remote.query or remote.fragment:
        raise ValueError("Loopback relay required")
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                state["unexpected_route"] = True
                return self.send_error(404)
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if req.get("model") != MODEL:
                state["unexpected_model"] = True
                return self.send_error(400)
            tools = [item for item in req.get("tools", [])
                     if item.get("function", {}).get("name", "").endswith("manager_usage")]
            if tools:
                state["offered"] = [name for name in ("manager_usage", "mcp__ac__manager_usage", "ac__manager_usage", "ac_manager_usage") if name == tools[0]["function"]["name"]]
            if len(tools) != 1:
                state["auxiliary_call_blocked"] = True
                return self.send_error(400)
            req["tools"] = tools
            for message in req["messages"]:
                if message.get("role") == "tool":
                    state["tool_readback"] = True
            with lock:
                if state["requests"] >= 2:
                    return self.send_error(429)
                state["requests"] += 1
            connection = http.client.HTTPConnection(remote.hostname, remote.port, timeout=45)
            try:
                connection.request("POST", remote.path.rstrip("/") + "/chat/completions", json.dumps(req).encode(),
                                   {"Content-Type": "application/json", "Authorization": "Bearer local-test"})
                result = connection.getresponse()
                data = result.read()
                state["http"] = result.status
                if b"tool_calls" in data:
                    state["has_tool_call"] = True
                if b"manager_usage" in data:
                    state["model_call"] = True
                self.send_response(result.status)
                self.send_header("Content-Type", result.getheader("Content-Type", "text/event-stream"))
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (OSError, http.client.HTTPException):
                state["relay_error"] = True
            finally:
                connection.close()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def run(binary, tmp, port, state):
    base = "http://127.0.0.1:" + str(port) + "/v1"
    work = tmp / "workspace"
    work.mkdir()
    config = tmp / ".qwen"
    config.mkdir()
    trace = tmp / "trace"
    settings = {
        "general": {"enableAutoUpdate": False},
        "security": {"auth": {"selectedType": "openai"}},
        "telemetry": {"enabled": False},
        "tools": {"toolSearch": {"enabled": False}},
        "mcpServers": {"ac": {"command": sys.executable, "args": [str(Path(__file__).resolve()), "--bridge", str(trace)],
                               "includeTools": ["manager_usage"], "trust": True, "alwaysLoadTools": True}},
    }
    (config / "settings.json").write_text(json.dumps(settings))
    env = dict(HOME=str(tmp), USERPROFILE=str(tmp), PATH=os.environ["PATH"], TERM="xterm-256color", CHOKIDAR_USEPOLLING="1",
               XDG_CONFIG_HOME=str(tmp / ".config"), TMPDIR=str(tmp), LANG="en_US.UTF-8",
               AGENT_CONNECTOR_DATA_DIR=str(tmp / "data"), OPENAI_API_KEY="local-test", OPENAI_BASE_URL=base,
               OPENAI_MODEL=MODEL, NO_PROXY="127.0.0.1,localhost", QWEN_CODE_DISABLE_AUTO_UPDATE="1")
    cmd = [binary, "--model", MODEL, "--auth-type", "openai", "--openai-base-url", base,
           "--core-tools", "mcp__ac__manager_usage", "--max-session-turns", "3",
           "--system-prompt", "Use only manager_usage. This is an isolated preference dialog check.",
           ]
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(work)
            os.execvpe(binary, cmd, env)
        finally:
            os._exit(1)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 146, 0, 0))
    start = time.monotonic()
    end = start + 55
    screen = ""
    responded = False
    submitted = False
    try:
        while time.monotonic() < end:
            if select.select([fd], [], [], .2)[0]:
                try:
                    raw = os.read(fd, 65536)
                except OSError:
                    break
                if not raw:
                    break
                screen += re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", raw.decode(errors="ignore"))
                screen = screen[-150000:]
            if not submitted and time.monotonic() > start + 5 and trace.exists():
                os.write(fd, PROMPT.encode())
                time.sleep(.3)
                os.write(fd, b"\r")
                submitted = True
            if trace.exists():
                state["mcp"] = trace.read_text().strip().splitlines()
            if ("Allow execution of MCP tool" in screen and "Yes, allow once" in screen
                    and 'from server "ac"' in screen and 'tool "manager_usage"' in screen
                    and not state.get("native_permission")):
                state["native_permission"] = True
                os.write(fd, b"\r")
            if "Choose a usage period" in screen and "Last 30 days" in screen and not responded:
                state["dialog"] = True
                os.write(fd, b"\x1b")
                responded = True
            if state.get("tool_readback") and state["requests"] == 2:
                time.sleep(1)
                break
            if state.get("unexpected_model") or state.get("relay_error"):
                break
        state["approved_once_label"] = "Yes, allow once" in screen
        state["watch_error"] = "EMFILE" in screen
    finally:
        os.close(fd)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", default="qwen")
    parser.add_argument("--relay-file", type=Path)
    parser.add_argument("--bridge", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.bridge:
        return bridge(args.bridge)
    if not args.relay_file or not shutil.which(args.bin):
        parser.error("Supply --relay-file and --bin for an installed Qwen Code")
    state = {"requests": 0, "dialog": False}
    server = gateway(args.relay_file.read_text().strip(), state)
    try:
        with tempfile.TemporaryDirectory() as name:
            run(args.bin, Path(name), server.server_port, state)
    finally:
        server.shutdown()
        server.server_close()
        print(json.dumps(state))
    evidence = state.get("mcp", [])
    if "interactive_call" not in evidence or not state.get("tool_readback") or not (
        state["dialog"] or ("no_form" in evidence and "unavailable" in evidence)
    ):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
