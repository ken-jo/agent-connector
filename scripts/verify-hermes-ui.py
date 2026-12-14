"""Exercise the installed Hermes CLI's MCP forms in an isolated PTY with one local model call.

Requires a built checkout and a local OpenAI-compatible relay URL in --relay-file.
The temporary profile has only Manager usage available. The test declines the final request.
"""
import argparse
import fcntl
import hashlib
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
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
MODEL = "qwen3.8-flash-next-iq3_xxs"
PROMPT = (
    "Local UI test. Call only mcp__ac__manager_usage once with exactly "
    '{"interactive": true}. Do not set days or host. No other tools or actions. '
    "After the response, only report status."
)


def gateway(url, evidence):
    endpoint = urlsplit(url)
    if endpoint.scheme != "http" or endpoint.hostname not in ("127.0.0.1", "localhost") or endpoint.query:
        raise ValueError("Use a loopback relay.")
    lock = threading.Lock()

    class Relay(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path != "/v1/models":
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"object": "list", "data": [{"id": MODEL, "object": "model"}]}).encode())

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send_error(404)
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            messages = req.get("messages", [])
            for msg in messages:
                if msg.get("role") == "tool" and "declined" in str(msg.get("content")):
                    evidence["declined"] = True
            tools = [t for t in req.get("tools", []) if t.get("function", {}).get("name") == "mcp__ac__manager_usage"]
            if not tools or req.get("model") != MODEL or not any(PROMPT in str(m.get("content")) for m in messages):
                evidence["ignored"] = True
                return self.send_error(400)
            with lock:
                if evidence["requests"]:
                    return self.send_error(400)
                evidence["requests"] += 1
            # Keep host context local and constrain the only model response to one tool.
            body = json.dumps({"model": MODEL, "messages": [{"role": "user", "content": PROMPT}],
                               "stream": False, "tools": tools, "temperature": 0, "max_tokens": 512})
            client = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=45)
            try:
                client.request("POST", endpoint.path.rstrip("/") + "/chat/completions", body,
                               {"Content-Type": "application/json", "Authorization": "Bearer local-test"})
                response = client.getresponse()
                data = json.loads(response.read())
                evidence["model_response"] = response.status == 200
                choice = data["choices"][0]
                call, = choice["message"]["tool_calls"]
                if call["function"]["name"] != "mcp__ac__manager_usage" or json.loads(call["function"]["arguments"]) != {"interactive": True}:
                    return self.send_error(400)
                evidence["model_tool"] = True
                if req.get("stream"):
                    chunk = {"id": data["id"], "object": "chat.completion.chunk", "model": MODEL, "created": int(time.time())}
                    def event(delta, finish):
                        chunk["choices"] = [{"index": 0, "delta": delta, "finish_reason": finish}]
                        return "data: " + json.dumps(chunk) + "\n\n"
                    wire = (event({"role": "assistant", "tool_calls": [{**call, "index": 0}]}, None)
                            + event({}, "tool_calls") + "data: [DONE]\n\n").encode()
                else:
                    wire = json.dumps(data).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream" if req.get("stream") else "application/json")
                self.send_header("Content-Length", str(len(wire)))
                self.end_headers()
                self.wfile.write(wire)
            except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
                evidence["relay_error"] = True
                self.send_error(400)
            finally:
                client.close()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def check(h, binary, home, port, evidence):
    work, config = home / "workspace", home / ".hermes"
    work.mkdir()
    config.mkdir()
    url = f"http://127.0.0.1:{port}/v1"
    settings = {
        "model": {"provider": "custom", "default": MODEL, "base_url": url},
        "mcp_servers": {"ac": {"command": shutil.which("node"), "args": [str(ROOT / "dist/cli.js"), "manager-mcp"],
                               "tools": {"include": ["manager_usage"]}}},
        "tools": {"tool_search": {"enabled": "off"}},
        "memory": {"memory_enabled": False, "user_profile_enabled": False},
        "telemetry": {"shared_metrics": {"enabled": False, "send": False, "offer_version": 2}},
        "display": {"interface": "cli", "show_banner": False},
    }
    (config / "config.yaml").write_text(json.dumps(settings))
    env = dict(HOME=str(home), OPENAI_API_KEY="local-test", OPENAI_BASE_URL=url, HERMES_HOME=str(config),
               HERMES_INSTALL_STATE_DIR=str(home / "runtime"), HERMES_DISABLE_LAZY_INSTALLS="1",
               PATH=os.environ["PATH"], PYTHONPATH=str(h), PYTHONDONTWRITEBYTECODE="1",
               AGENT_CONNECTOR_DATA_DIR=str(home / "data"), TERM="xterm-256color", LANG="en_US.UTF-8",
               SHELL="/bin/sh", NO_COLOR="1", PROMPT_TOOLKIT_NO_CPR="1", HERMES_SKIP_UPDATE_CHECK="1")
    pid, fd = pty.fork()
    if not pid:
        os.chdir(work)
        os.execve(binary, [str(binary), "-m", "hermes_cli.main", "chat", "--cli", "--ignore-rules",
                           "--max-turns", "2", "--provider", "custom", "--base-url", url, "--api-key", "local-test",
                           "-m", MODEL, "-t", "mcp-ac", "-q", PROMPT], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 44, 135, 0, 0))

    def screen(words, timeout):
        received = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if evidence.get("declined"):
                return False
            if not select.select([fd], [], [], .15)[0]:
                continue
            try:
                block = os.read(fd, 65536)
            except OSError:
                break
            if not block:
                break
            received = (received + block)[-150000:]
            text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]|\x1b\(B", "", received.decode("utf8", "ignore"))
            compact = re.sub(r"\s+", "", text)
            if all(word in compact for word in words):
                return True
        return False

    try:
        for name, words in [
            ("selection", ["Chooseausageperiod", "Today", "Last7days", "Last30days"]),
            ("confirmation", ["per-hostbreakdown", "Yes", "No"]),
            ("approval", ["Readlocalusage", "Deny", "Approveonce"]),
        ]:
            evidence[name] = screen(words, 55 if name == "selection" else 10)
            if not evidence[name]:
                return
            time.sleep(.3)
            os.write(fd, b"\r")
        screen(["__wait_for_tool_reply__"], 5)
    finally:
        try:
            os.killpg(pid, signal.SIGTERM)
            time.sleep(.3)
            if not os.waitpid(pid, os.WNOHANG)[0]:
                os.killpg(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
        except ProcessLookupError:
            pass
        os.close(fd)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hermes-root", type=Path, default=Path.home() / ".hermes/hermes-agent")
    parser.add_argument("--python", type=Path, help="Hermes managed Python executable")
    parser.add_argument("--relay-file", required=True, type=Path)
    args = parser.parse_args()
    checkout = args.hermes_root.resolve()
    executable = args.python
    if not executable:
        key = hashlib.sha256(str(checkout).encode()).hexdigest()[:16]
        facts = json.loads((checkout.parent / "installs" / key / "facts.json").read_text())
        executable = Path(facts["packages"]["venv"]["environment"]) / "bin/python"
    evidence = {"model": MODEL, "requests": 0}
    server = gateway(args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-hermes-qa-") as d:
            check(checkout, executable, Path(d), server.server_port, evidence)
    finally:
        server.shutdown()
        server.server_close()
    print(json.dumps(evidence))
    raise SystemExit(0 if all(evidence.get(k) for k in ("model_tool", "selection", "confirmation", "approval", "declined")) else 1)
