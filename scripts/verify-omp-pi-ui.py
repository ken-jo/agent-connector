#!/usr/bin/env python3
"""Local PTY smoke test. No terminal transcripts or user credentials are collected."""
import argparse
import fcntl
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
import time
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
QUESTION = ('Use the ac_choose tool exactly once now. Ask "Pick format" with '
            'choices ["Brief", "Detailed"] in that order. Wait for the result. '
            'Then respond with only PICKED_ followed by the chosen value in uppercase.')
CONTROL = re.compile(r"\x1b(?:\[[0-9;:?>=]*[a-zA-Z~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")


def launch(args, directory):
    omp = args.host == "omp"
    extension = ROOT / "connectors" / ("omp-vault.mjs" if omp else "pi-interactions.mjs")
    cmd = [args.bin or args.host, "--no-session", "--no-extensions", "--no-skills", "--offline",
           "-e", str(extension), "--tools", "vault_save_local" if args.live_vault else "ac_choose"]
    env = {**os.environ, "TERM": "xterm-256color", "AGENT_CONNECTOR_DATA_DIR": str(directory / "data")}
    if omp:
        cmd.extend(["--no-rules", "--no-title", "--no-lsp", "--no-pty", "--no-context-files",
                    "--only-mcp", "ac-no-servers"])
    else:
        agent = directory / "pi-agent"
        agent.mkdir(mode=0o700)
        env.update(HOME=str(directory), PI_CODING_AGENT_DIR=str(agent))
        cmd.extend(["--no-prompt-templates", "--no-builtin-tools"])
        if args.live:
            origin = urlsplit(args.local_url or "")
            if origin.scheme != "http" or origin.hostname not in {"localhost", "127.0.0.1", "::1"} or origin.username or origin.password or origin.query or origin.fragment:
                raise ValueError("Pi requires a trusted local loopback relay")
            config = {"providers": {"ac-local": {
                "baseUrl": args.local_url, "api": "openai-completions", "apiKey": "local-test",
                "models": [{"id": args.model, "name": "Local test", "contextWindow": 131072, "maxTokens": 4096}],
            }}}
            (agent / "models.json").write_text(json.dumps(config))
    if args.live:
        cmd.extend(["--model", args.model if omp else "ac-local/" + args.model])
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(directory)
            os.execvpe(cmd[0], cmd, env)
        finally:
            os._exit(1)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 140, 0, 0))
    return pid, fd


def read(fd, seconds, expected=None):
    end = time.monotonic() + seconds
    output = b""
    while time.monotonic() < end:
        if select.select([fd], [], [], 0.1)[0]:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            output = (output + chunk)[-500000:]
            if expected and expected.encode() in output:
                break
    return CONTROL.sub("", output.decode("utf8", "ignore"))


def check(frame, expected, stage):
    if expected not in frame:
        known = ["401", "403", "429", "500", "not found", "No models", "connection refused",
                 "timed out", "Permission denied", "EPERM", "error", "Error", "API key",
                 "ac_choose", "Pick format", "Brief", "Detailed", "accepted", "PICKED_"]
        hints = [name for name in known if name in frame]
        raise RuntimeError(f"{stage} failed, detected markers {hints}")


def submit(fd, text):
    os.write(fd, text.encode("utf8"))
    read(fd, 0.4)
    os.write(fd, b"\r")


def verify(fd, args):
    startup = read(fd, 4)
    if not startup or "Failed to load extension" in startup:
        raise RuntimeError("No usable TUI")
    if args.live_vault:
        submit(fd, 'Call vault_save_local exactly once with alias "sample-test" and provider "generic". '
                   'The user will cancel the synthetic demo. Do not ask for any secret, never retry. '
                   'Wait for the tool and respond with DEMO_CANCELLED only if cancelled.')
        verify_mask(fd, args)
    elif args.live:
        submit(fd, QUESTION)
        dialog = read(fd, 70, "Preference ·")
        dialog += read(fd, .4)
        check(dialog, "Preference ·", "model tool call")
        check(dialog, "Detailed", "choice display")
        os.write(fd, b"\x1b[B")
        read(fd, .3)
        os.write(fd, b"\r")
        reply = read(fd, 65, "PICKED_DETAILED")
        check(reply, "PICKED_DETAILED", "model readback")
        print(args.host, "PASS model tool call, second choice and readback")
    else:
        submit(fd, "/ac-interact")
        for choice in ("Approve once", "Detailed", "Yes"):
            check(read(fd, 3, choice), choice, "native dialog")
            os.write(fd, b"\x1b[B")
            read(fd, .3)
            os.write(fd, b"\r")
        check(read(fd, 3, "Preview complete"), "Preview complete", "preview")
        print(args.host, "PASS native approval, choice and confirmation")
        submit(fd, "/vault-add sample-test")
        verify_mask(fd, args)


def verify_mask(fd, args):
    prompt = read(fd, 55 if args.live else 3, "Agent Vault · sample-test")
    prompt += read(fd, .3)
    check(prompt, "Agent Vault · sample-test", "masked prompt")
    check(prompt, "API key", "masked prompt")
    synthetic = "ExampleOnly723"
    os.write(fd, synthetic.encode())
    masked = read(fd, .6)
    os.write(fd, b"\x1b")
    cancelled = read(fd, 1)
    if synthetic in masked + cancelled or "•••" not in masked:
        raise RuntimeError("Masking could not be verified")
    if args.live:
        cancelled += read(fd, 50, "DEMO_CANCELLED") if "DEMO_CANCELLED" not in cancelled else ""
        check(cancelled, "DEMO_CANCELLED", "model cancellation readback")
        if synthetic in cancelled:
            raise RuntimeError("Unexpected echo")
    else:
        check(cancelled, "ancelled", "synthetic cancel")
    print(args.host, "PASS synthetic masking and cancellation", "with model readback" if args.live else "")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("host", choices=["omp", "pi"])
    parser.add_argument("--bin", help="Absolute path to the host executable")
    parser.add_argument("--live", action="store_true", help="Send one synthetic preference question to the configured test model")
    parser.add_argument("--live-vault", action="store_true", help="Ask the local model for a private prompt and cancel it")
    parser.add_argument("--model", help="OMP provider/model or model ID on a Pi loopback relay")
    parser.add_argument("--local-url", help="Pi test relay URL, without credentials")
    args = parser.parse_args()
    args.live = args.live or args.live_vault
    if not shutil.which(args.bin or args.host):
        parser.error("Host executable not found")
    if args.live and not args.model:
        parser.error("--live requires --model")
    with tempfile.TemporaryDirectory() as tmp:
        pid, fd = launch(args, Path(tmp))
        try:
            verify(fd, args)
        finally:
            os.close(fd)
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


if __name__ == "__main__":
    main()
