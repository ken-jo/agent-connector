"""Run OpenCode v2 in a clean PTY, decline an interactive Manager request and print only QA flags.

Requires a built checkout, Node and an isolated local OpenAI-compatible relay with no credentials.
Usage: python3 scripts/verify-opencode-ui.py --opencode /path/to/opencode --relay-file /path/to/local-url
"""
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
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
MODEL = "qwen3.8-flash-next-iq3_xxs"
PROMPT = (
    "Isolated local UI test. Use only the execute tool, exactly once. "
    "Its code must be: return await tools.ac.manager_usage({interactive:true}) "
    "This is the verified tool path. Do not use shell, files, network or any other tool. "
    "Wait for the tool to finish. Then answer with just its status, with no further tool calls."
)


def gateway(url, evidence):
    """Bound the number of synthetic model turns. Keep the relay address outside the host."""
    endpoint = urlsplit(url)
    if endpoint.scheme != "http" or endpoint.hostname not in ("127.0.0.1", "localhost") or endpoint.query:
        raise ValueError("A loopback HTTP relay is required")
    lock = threading.Lock()

    class Relay(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send_error(404)
            body = self.rfile.read(int(self.headers["Content-Length"]))
            request = json.loads(body)
            if request.get("model") != MODEL:
                return self.send_error(400)
            with lock:
                if evidence["requests"] >= 5:
                    return self.send_error(429)
                evidence["requests"] += 1
            for msg in request["messages"]:
                if msg["role"] == "tool" and '"declined"' in str(msg.get("content")):
                    evidence["declined"] = True
            client = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=60)
            try:
                client.request("POST", endpoint.path.rstrip("/") + "/chat/completions", body,
                               {"Content-Type": "application/json", "Authorization": "Bearer local-test"})
                result = client.getresponse()
                data = result.read()
                if result.status == 200 and request.get("tools"):
                    evidence["model_response"] = True
                    if b"manager_usage" in data:
                        evidence["model_tool"] = True
                self.send_response(result.status)
                self.send_header("Content-Type", result.getheader("Content-Type", "text/event-stream"))
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (OSError, http.client.HTTPException):
                evidence["relay_error"] = True
            finally:
                client.close()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def check(binary, home, port, evidence):
    work = home / "workspace"
    work.mkdir()
    config = home / ".config/opencode"
    config.mkdir(parents=True)
    settings = {
        "model": "local/" + MODEL,
        "providers": {"local": {
            "name": "Local QA", "env": ["QA_MODEL_KEY"],
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": {"baseURL": f"http://127.0.0.1:{port}/v1"},
            "models": {MODEL: {"name": "Qwen Flash QA"}},
        }},
        "mcp": {"servers": {"ac": {"type": "local", "command": [
            shutil.which("node"), str(ROOT / "dist/cli.js"), "manager-mcp",
        ]}}},
    }
    (config / "opencode.json").write_text(json.dumps(settings))
    env = dict(QA_MODEL_KEY="local-test", HOME=str(home), USERPROFILE=str(home), TERM="xterm-256color",
               PATH=os.environ["PATH"], XDG_CONFIG_HOME=str(home / ".config"), XDG_CACHE_HOME=str(home / ".cache"),
               XDG_STATE_HOME=str(home / ".local/state"), XDG_DATA_HOME=str(home / ".local/share"),
               AGENT_CONNECTOR_DATA_DIR=str(home / "data"), SHELL="/bin/sh", LANG="en_US.UTF-8")
    pid, fd = pty.fork()
    if not pid:
        os.chdir(work)
        os.execve(binary, ["opencode", "--standalone"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 130, 0, 0))

    def screen(required, timeout):
        received = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], 0.15)[0]:
                continue
            received = (received + os.read(fd, 65536))[-200000:]
            text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", received.decode("utf8", "ignore"))
            text = re.sub(r"\s+", "", text)
            if all(word in text for word in required):
                return True
        return False

    try:
        evidence["ready"] = screen(["QwenFlashQA", "MCP"], 15)
        if not evidence["ready"]:
            return
        time.sleep(0.55)
        os.write(fd, PROMPT.encode())
        time.sleep(0.4)
        os.write(fd, b"\r")
        steps = [
            ("selection", ["Selection", "Today", "Last7days", "Last30days"]),
            ("confirmation", ["Confirmation", "No", "Yes"]),
            ("approval", ["Approval", "Deny", "Approveonce"]),
        ]
        for name, labels in steps:
            evidence[name] = screen(labels, 65 if name == "selection" else 8)
            if not evidence[name]:
                return
            # Select Today, omit the breakdown, then explicitly deny the read.
            time.sleep(0.25)
            os.write(fd, b"\r")
        for _ in range(80):
            if evidence.get("declined"):
                break
            time.sleep(0.1)
    finally:
        try:
            os.killpg(pid, signal.SIGTERM)
            for _ in range(20):
                if os.waitpid(pid, os.WNOHANG)[0]:
                    break
                time.sleep(0.05)
            else:
                os.killpg(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
        except ProcessLookupError:
            pass
        os.close(fd)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--opencode", default=shutil.which("opencode"))
    parser.add_argument("--relay-file", required=True, type=Path)
    args = parser.parse_args()
    if not args.opencode or not (ROOT / "dist/cli.js").exists() or not shutil.which("node"):
        parser.error("OpenCode v2, Node and a built checkout are required.")
    evidence = {"model": MODEL, "requests": 0}
    server = gateway(args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-opencode-qa-") as folder:
            check(str(Path(args.opencode).resolve()), Path(folder), server.server_port, evidence)
    finally:
        server.shutdown()
        server.server_close()
    print(json.dumps(evidence))
    raise SystemExit(0 if all(evidence.get(k) for k in (
        "model_response", "selection", "confirmation", "approval", "declined",
    )) else 1)
