// Raw-mode key codes the hidden prompt reacts to.
const KEY_CTRL_C = "\u0003";
const KEY_CTRL_D = "\u0004";
const KEY_DELETE = "\u007f";

/** Thrown by the hidden prompt on Ctrl-C. */
export class PromptAborted extends Error {
  constructor() {
    super("aborted");
    this.name = "PromptAborted";
  }
}

/**
 * Raw-mode hidden prompt on the controlling TTY: no echo, backspace edits,
 * Enter (or Ctrl-D) submits, Ctrl-C aborts. The label goes to stderr so
 * stdout stays clean for the confirmation line.
 */
export function hiddenPrompt(label: string, signal?: AbortSignal): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY || signal?.aborted) return Promise.reject(new PromptAborted());
  const stdin = process.stdin as NodeJS.ReadStream & {
    setRawMode?: (mode: boolean) => unknown;
    isRaw?: boolean;
  };
  return new Promise<string>((resolve, reject) => {
    const wasRaw = stdin.isRaw === true;
    const restoreMode = (): void => {
      if (typeof stdin.setRawMode === "function") stdin.setRawMode(wasRaw);
    };
    // The terminal must not be left in raw mode when the process dies
    // mid-prompt: restore on exit, and on a signal restore then re-raise it.
    const SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
    const onSignal = (signal: NodeJS.Signals): void => {
      restoreMode();
      process.removeListener(signal, onSignal);
      process.kill(process.pid, signal);
    };
    process.once("exit", restoreMode);
    if (!wasRaw) for (const signal of SIGNALS) process.on(signal, onSignal);
    if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
    process.stderr.write(`${label} `);
    stdin.setEncoding("utf8");
    stdin.resume();
    const chars: string[] = [];
    const finish = (outcome: () => void): void => {
      signal?.removeEventListener("abort", abort);
      stdin.removeListener("data", onData);
      process.removeListener("exit", restoreMode);
      for (const signal of SIGNALS) process.removeListener(signal, onSignal);
      restoreMode();
      stdin.pause();
      process.stderr.write("\n");
      outcome();
    };
    const onData = (chunk: string | Buffer): void => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const ch of text) {
        if (ch === KEY_CTRL_C) return finish(() => reject(new PromptAborted()));
        if (ch === "\r" || ch === "\n" || ch === KEY_CTRL_D) {
          return finish(() => resolve(chars.join("")));
        }
        if (ch === KEY_DELETE || ch === "\b") chars.pop();
        else chars.push(ch);
      }
    };
    const abort = () => finish(() => reject(new PromptAborted()));
    signal?.addEventListener("abort", abort, { once: true });
    stdin.on("data", onData);
  });
}
