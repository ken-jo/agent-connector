import { listenForPrivateInput } from "../sdk/input-channel.js";
import { terminalPrompt } from "../sdk/private-input.js";
import { inputMessages, saveFromPrompt } from "./terminal.js";

/** A dedicated foreground terminal. Discard idle keystrokes without echo. */
export async function runVaultTui() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY || !stderr.isTTY) throw new Error("Open an interactive terminal.");
  const wasRaw = stdin.isRaw;
  const waiting = () => stderr.write("Waiting for a Vault request · Ctrl+C to exit\n");
  const receiver = await listenForPrivateInput("agent-vault", async ({ alias, provider }, signal) => {
    stdin.off("data", idle);
    try {
      const status = await saveFromPrompt(alias, provider, terminalPrompt, undefined, signal);
      stderr.write(inputMessages[status] + "\n");
      return status;
    } finally {
      if (!closed) { stdin.on("data", idle).resume(); waiting(); }
    }
  });
  let closed = false;
  function idle(chunk: Buffer | string) {
    if (chunk.includes("\x03")) close();
  }
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  function close() {
    if (closed) return;
    closed = true;
    receiver.close();
    stdin.off("data", idle).off("end", close).pause();
    stdin.setRawMode(wasRaw);
    for (const name of signals) process.off(name, close);
    process.off("exit", close);
  }
  for (const name of signals) process.once(name, close);
  process.once("exit", close);
  stdin.setRawMode(true).on("data", idle).once("end", close).resume();
  stderr.write("Agent Vault · Local private input · Ctrl+C cancels an active prompt\n");
  waiting();
}
