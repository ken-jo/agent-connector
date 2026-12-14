"""Exercise Claude Code's native MCP forms against an isolated local model.

Run after npm run build on a POSIX machine with Claude Code 2.1.346 and Node.
Pass --relay-file with a private loopback OpenAI-compatible base URL ending in /v1.
The test Messages adapter restricts inference to one read-only MCP tool, answers
auxiliary title requests locally and never forwards host context or credentials.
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
TOOL = "mcp__ac__manager_usage"
PROMPT = (
    'Use mcp__ac__manager_usage exactly once with only {"interactive":true}. '
    'Wait for the result and reply with just the status. Do not retry.'
)


def encode_message(model, block, stream):
    """Frame a single text or tool block for the Anthropic Messages client."""
    tool = block["type"] == "tool_use"
    stop = "tool_use" if tool else "end_turn"
    msg = dict(id="msg_ui_test", type="message", role="assistant", model=model, content=[block],
               stop_reason=stop, stop_sequence=None, usage=dict(input_tokens=1, output_tokens=1))
    if not stream:
        return json.dumps(msg).encode(), "application/json"
    empty = dict(block, input={}) if tool else dict(type="text", text="")
    delta = (dict(type="input_json_delta", partial_json=json.dumps(block["input"])) if tool
             else dict(type="text_delta", text=block["text"]))
    events = [
        ("message_start", dict(message=dict(msg, content=[], stop_reason=None))),
        ("content_block_start", dict(index=0, content_block=empty)),
        ("content_block_delta", dict(index=0, delta=delta)),
        ("content_block_stop", dict(index=0)),
        ("message_delta", dict(delta=dict(stop_reason=stop, stop_sequence=None), usage=dict(output_tokens=1))),
        ("message_stop", {}),
    ]
    return "".join(f"event: {kind}\ndata: {json.dumps(dict(type=kind, **body))}\n\n"
                   for kind, body in events).encode(), "text/event-stream"


def gateway(base_url, evidence):
    endpoint = urlsplit(base_url)
    if endpoint.scheme != "http" or endpoint.hostname not in ("localhost", "127.0.0.1") or endpoint.query:
        raise ValueError("A local HTTP relay is required.")
    history = [{"role": "user", "content": PROMPT}]

    def translate(body):
        tool = next((t for t in body.get("tools", []) if t.get("name") == TOOL), None)
        if not tool:
            return dict(type="text", text="Local UI test")
        if "interactive" not in tool["input_schema"]["properties"] or PROMPT not in json.dumps(body).replace('\\"', '"'):
            raise ValueError()
        if len(history) == 2:
            # Verify that the CLI actually returned a denial. No raw transcript is forwarded.
            blocks = body["messages"][-1]["content"]
            result = next(b for b in blocks if b["type"] == "tool_result" and b["tool_use_id"] == "toolu_test")
            if not re.search(r'"status"\s*:\s*"declined"', str(result["content"])):
                raise ValueError()
            evidence["declined"] = True
            history.append(dict(role="tool", tool_call_id="toolu_test", content='{"status":"declined"}'))
        if evidence["requests"] >= 2:
            raise ValueError()
        spec = dict(name=TOOL, description=tool["description"], parameters=tool["input_schema"])
        payload = dict(model=MODEL, messages=history, stream=False, max_tokens=512,
                       temperature=0, tools=[dict(type="function", function=spec)])
        client = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=60)
        try:
            evidence["requests"] += 1
            print("Model request", evidence["requests"], flush=True)
            client.request("POST", endpoint.path.rstrip("/") + "/chat/completions", json.dumps(payload),
                           {"Content-Type": "application/json", "Authorization": "Bearer local-test"})
            response = client.getresponse()
            if response.status != 200:
                raise ValueError()
            answer = json.loads(response.read())["choices"][0]["message"]
        finally:
            client.close()
        if len(history) == 1:
            call, = answer["tool_calls"]
            function = call["function"]
            args = json.loads(function["arguments"])
            if function["name"] != TOOL or set(args) != {"interactive"} or args["interactive"] is not True:
                raise ValueError()
            history.append(dict(role="assistant", content=None, tool_calls=[dict(call, id="toolu_test")]))
            evidence["model_tool"] = True
            return dict(type="tool_use", id="toolu_test", name=TOOL, input=args)
        evidence["model_reply"] = "declined" in (answer.get("content") or "").lower()
        return dict(type="text", text=answer.get("content") or "No text")

    class Messages(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path.split("?")[0] != "/v1/messages":
                return self.send_error(404)
            try:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                data, mime = encode_message(body["model"], translate(body), body.get("stream"))
            except Exception as error:
                evidence["adapter_error"] = type(error).__name__
                return self.send_error(400)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Messages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def check(binary, home, port, evidence):
    work = home / "workspace"
    work.mkdir()
    config = {"mcpServers": {"ac": {"command": shutil.which("node"), "args": [str(ROOT / "dist/cli.js"), "manager-mcp"]}}}
    (home / ".claude.json").write_text(json.dumps({
        "hasCompletedOnboarding": True, "theme": "dark", "lastOnboardingVersion": "2.1.346",
        "projects": {str(work.resolve()): {"hasTrustDialogAccepted": True}},
    }))
    env = dict(ANTHROPIC_API_KEY="local-test", ANTHROPIC_BASE_URL=f"http://127.0.0.1:{port}", HOME=str(home),
               TERM="xterm-256color", PATH=os.environ["PATH"], AGENT_CONNECTOR_DATA_DIR=str(home / "data"),
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DISABLE_AUTOUPDATER="1",
               ENABLE_TOOL_SEARCH="false", SHELL="/bin/sh", LANG="en_US.UTF-8")
    args = [binary, "--bare", "--model", "claude-sonnet-4-6", "--strict-mcp-config", "--mcp-config",
            json.dumps(config), "--setting-sources", "user", "--permission-mode", "default",
            "--tools", "", "--allowedTools", TOOL, "--system-prompt", "Use the Manager MCP tool as instructed."]
    pid, fd = pty.fork()
    if not pid:
        os.chdir(work)
        os.execve(binary, args, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 42, 140, 0, 0))

    def screen(words, timeout=6):
        received = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], 0.1)[0]:
                continue
            received = (received + os.read(fd, 65536))[-100000:]
            text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", received.decode("utf8", "ignore"))
            text = re.sub(r"\s+", "", text)
            if words and all(word in text for word in words):
                return True
        return False

    def send(data):
        time.sleep(0.2)
        os.write(fd, data)

    try:
        # The only configured key is this test's inert placeholder.
        if screen(["ANTHROPIC_API_KEY", "local-test", "No(recommended)"]):
            send(b"\x1b[A")
            send(b"\r")
        evidence["ready"] = screen(["ClaudeCode", "workspace"])
        print("Claude Code PTY ready", evidence["ready"], flush=True)
        if not evidence["ready"]:
            return
        # Allow MCP discovery and input mounting to finish before sending the turn.
        screen(None, 2)
        send(PROMPT.encode())
        screen(None, 0.4)
        send(b"\r")
        for label, first, alternatives in [
            ("Selection", "Today", ["Last7days", "Last30days"]),
            ("Confirmation", "No", ["Yes"]),
            ("Approval", "Deny", ["Approveonce"]),
        ]:
            if not screen([label, "notset"], 65 if label == "Selection" else 8):
                return
            send(b"\x1b[C")
            if not screen([first, *alternatives]):
                return
            send(b"\r")
            if not screen([label + "*:" + first, "Accept"]):
                return
            evidence[label.lower()] = True
            print("Verified", label, flush=True)
            send(b"\r")
        for _ in range(300):
            if "model_reply" in evidence or "adapter_error" in evidence:
                break
            time.sleep(0.1)
    finally:
        # The launcher can move process groups. Reap the immediate child
        # with a bounded wait even when its original process group is gone.
        os.close(fd)
        for sig in (signal.SIGTERM, signal.SIGKILL):
            for stop in (os.killpg, os.kill):
                try:
                    stop(pid, sig)
                except ProcessLookupError:
                    pass
            for _ in range(20):
                if os.waitpid(pid, os.WNOHANG)[0]:
                    break
                time.sleep(0.05)
            else:
                continue
            break
        else:
            evidence["cleanup_failed"] = True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--claude", default=shutil.which("claude"))
    parser.add_argument("--relay-file", type=Path, required=True)
    args = parser.parse_args()
    if not args.claude or not shutil.which("node") or not (ROOT / "dist/cli.js").exists():
        parser.error("Claude Code, Node and a built checkout are required.")
    evidence = {"model": MODEL, "requests": 0}
    server = gateway(args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-claude-ui-") as directory:
            check(args.claude, Path(directory), server.server_port, evidence)
            print(json.dumps(evidence), flush=True)
    finally:
        server.shutdown()
        server.server_close()
    raise SystemExit(0 if not evidence.get("cleanup_failed") and all(evidence.get(k) for k in (
        "model_tool", "selection", "confirmation", "approval", "declined", "model_reply",
    )) else 1)
