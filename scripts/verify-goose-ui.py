"""Goose agent test in an isolated interactive terminal with a local model.
Use an OpenAI-compatible loopback relay. Never supply credentials to this script.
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
shared = runpy.run_path(str(ROOT / "scripts/verify-opencode-ui.py"))
MODEL = shared["MODEL"]
PROMPT = ("Use only ac__manager_usage with interactive=true and no other arguments. "
          "It is a local dialog test. Do not call any other tool. Report the returned status only.")


def check(home, port, evidence):
    env = dict(PATH=os.environ["PATH"], HOME=home, GOOSE_PATH_ROOT=home,
               XDG_CONFIG_HOME=home+"/.config", XDG_CACHE_HOME=home+"/.cache",
               XDG_DATA_HOME=home+"/.local/share", XDG_STATE_HOME=home+"/.state",
               TERM="xterm-256color", LANG="en_US.UTF-8", AGENT_CONNECTOR_DATA_DIR=home+"/data",
               SHELL="/bin/sh", OPENAI_API_KEY="local-test", OPENAI_HOST=f"http://127.0.0.1:{port}",
               GOOSE_PROVIDER="openai", GOOSE_MODEL=MODEL, GOOSE_MODE="auto",
               GOOSE_DISABLE_KEYRING="1", GOOSE_TELEMETRY_ENABLED="false")
    pid, fd = pty.fork()
    if not pid:
        os.chdir(home)
        os.execve(shutil.which("goose"), [
            "goose", "session", "--no-profile", "--max-turns", "3", "--with-extension",
            f'ac:{shutil.which("node")} {ROOT}/dist/cli.js manager-mcp',
        ], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 136, 0, 0))

    def wait_for(*markers, timeout=45):
        end = time.monotonic() + timeout
        buf = b""
        while time.monotonic() < end:
            if not select.select([fd], [], [], 0.2)[0]:
                continue
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                return False
            if not chunk:
                return False
            if b"\x1b[6n" in chunk:
                os.write(fd, b"\x1b[2;1R")
            buf = (buf + chunk)[-65536:]
            text = re.sub(r"\x1b\[[0-9;:?>=]*[a-zA-Z~]", "", buf.decode("utf8", "ignore"))
            if all(marker in text for marker in markers):
                return True
        return False

    try:
        time.sleep(2)
        if not wait_for("goose is ready", timeout=12):
            return
        evidence["ready"] = True
        time.sleep(.5)
        os.write(fd, PROMPT.encode())
        wait_for("interactive=true", timeout=.4)
        os.write(fd, b"\r")
        for key, markers in [
            ("selection", ("Choose a usage period", "Today", "Last 30 days")),
            ("confirmation", ("Include the per-host breakdown", "No", "Yes")),
            ("approval", ("Read local usage", "Deny", "Approve once")),
        ]:
            if not wait_for(*markers):
                return
            evidence[key] = True
            # Only select the first entry (Today, No, Deny).
            os.write(fd, b"\r")
        evidence["visible_decline"] = wait_for("declined", timeout=25)
        # Goose renders the tool result before submitting the next turn.
        deadline = time.monotonic() + 12
        while not evidence.get("declined") and time.monotonic() < deadline:
            wait_for("goose is ready", timeout=.25)
    finally:
        try:
            os.killpg(pid, signal.SIGTERM)
            os.waitpid(pid, 0)
        except ProcessLookupError:
            pass
        os.close(fd)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--relay-file", required=True, type=Path)
    args = parser.parse_args()
    if not shutil.which("goose") or not shutil.which("node") or not (ROOT/"dist/cli.js").exists():
        parser.error("Goose, Node and a built checkout are required.")
    evidence = {"model": MODEL, "requests": 0}
    server = shared["gateway"](args.relay_file.read_text().strip(), evidence)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-goose-qa-") as folder:
            check(folder, server.server_port, evidence)
    finally:
        server.shutdown()
        server.server_close()
    print(json.dumps(evidence))
    raise SystemExit(0 if all(evidence.get(k) for k in (
        "model_response", "selection", "confirmation", "approval", "declined",
    )) else 1)
