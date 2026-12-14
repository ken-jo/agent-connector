"""Verify interactive GitHub Copilot CLI BYOK and local Manager MCP on a clean PTY.

Requires a built checkout, Node, Copilot CLI and a credential-free loopback relay.
Run with python3 scripts/verify-copilot-ui.py --relay-file /path/to/relay-url
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import runpy
import select
import shutil
import signal
import struct
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
# The same loopback-only bounded gateway keeps provider addresses out of the host.
shared = runpy.run_path(str(ROOT / 'scripts/verify-opencode-ui.py'))
MODEL = shared["MODEL"]
PROMPT = (
    "Synthetic UI test. Call the ac-manager_usage MCP tool exactly once with "
    '{"interactive":true} and no other arguments. Do not set days. '
    "Do not call any other tool or use any shell, files, or network. "
    "Wait for the tool result, then reply with only its status."
)


def check(binary, home, port, evidence):
    work = home / "workspace"
    work.mkdir()
    env = dict(
        HOME=str(home), USERPROFILE=str(home), PATH=os.environ["PATH"], TERM="xterm-256color",
        SHELL="/bin/sh", LANG="en_US.UTF-8", COPILOT_HOME=str(home / ".copilot"),
        COPILOT_OFFLINE="true", COPILOT_AUTO_UPDATE="false", COPILOT_PLUGIN_DIR_ONLY="true",
        COPILOT_MCP_TOOL_CACHE="false", COPILOT_PROVIDER_TYPE="openai", COPILOT_MODEL=MODEL,
        COPILOT_PROVIDER_BASE_URL=f"http://127.0.0.1:{port}/v1", COPILOT_PROVIDER_API_KEY="local-test",
        COPILOT_PROVIDER_WIRE_API="completions", AGENT_CONNECTOR_DATA_DIR=str(home / "data"),
        XDG_CONFIG_HOME=str(home / ".config"), XDG_CACHE_HOME=str(home / ".cache"),
        XDG_STATE_HOME=str(home / ".local/state"), XDG_DATA_HOME=str(home / ".local/share"),
    )
    mcp = {"mcpServers": {"ac": {"type": "local", "command": shutil.which("node"),
           "args": [str(ROOT / "dist/cli.js"), "manager-mcp"], "tools": ["manager_usage"]}}}
    # --no-ask-user also suppresses MCP forms on Copilot 1.0.125. Limit tools instead.
    argv = [binary, "--disable-builtin-mcps", "--disable-client-telemetry", "--no-auto-update",
            "--no-custom-instructions", "--no-mouse", "--sync-session=off",
            "--additional-mcp-config", json.dumps(mcp), "--deny-tool", "shell", "write", "read", "url",
            "--available-tools", "ac-manager_usage",
            "--mode", "interactive"]
    pid, fd = pty.fork()
    if not pid:
        os.chdir(work)
        os.execve(binary, argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 42, 138, 0, 0))

    def screen(words, timeout):
        raw = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], 0.2)[0]:
                continue
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            raw = (raw + chunk)[-150000:]
            text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", raw.decode("utf8", "ignore"))
            text = re.sub(r"\s+", "", text)
            if all(word in text for word in words):
                return True
        return False

    try:
        evidence["trust"] = screen(["Confirmfoldertrust", "1.Yes", "3.No"], 18)
        if evidence["trust"]:
            time.sleep(0.2)
            os.write(fd, b"\r")
        evidence["ready"] = screen(["ManualApproval"], 10)
        if not evidence["ready"]:
            return
        time.sleep(1.5)
        os.write(fd, b"\x1b[200~" + PROMPT.encode() + b"\x1b[201~")
        time.sleep(0.4)
        os.write(fd, b"\r")
        for flag, labels in [
            ("permission", ["manager_usage:", "awaitingapproval"]),
            ("selection", ["Chooseausageperiod", "Today", "Last7days", "Last30days"]),
            ("confirmation", ["Includetheper-hostbreakdown", "No", "Yes"]),
            ("approval", ["Readlocalusage", "Deny", "Approveonce"]),
        ]:
            evidence[flag] = screen(labels, 45 if flag == "permission" else 7)
            if not evidence[flag]:
                return
            time.sleep(0.35)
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
    parser.add_argument("--copilot", default=shutil.which("copilot"))
    parser.add_argument("--relay-file", required=True, type=Path)
    args = parser.parse_args()
    if not args.copilot or not (ROOT / "dist/cli.js").exists() or not shutil.which("node"):
        parser.error("Copilot CLI, Node and a built checkout are required.")
    evidence = {"model": MODEL, "requests": 0}
    server = shared["gateway"](args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-copilot-qa-") as folder:
            check(args.copilot, Path(folder), server.server_port, evidence)
    finally:
        server.shutdown()
        server.server_close()
    print(json.dumps(evidence))
    raise SystemExit(0 if all(evidence.get(k) for k in (
        "model_response", "model_tool", "permission", "selection", "confirmation", "approval", "declined",
    )) else 1)
