import { canOpenBrowser, openBrowser } from "../core/oauth/browser.js";
import { dataRoot } from "../core/paths.js";
import { startLocalHttp } from "../local/http.js";
import { serveStdio } from "../sdk/stdio.js";
import { terminalPrompt } from "../sdk/private-input.js";
import { checkDevice, deviceMethod } from "./device-auth.js";
import { VaultStore } from "./store.js";
import { inputMessages, saveFromPrompt } from "./terminal.js";
import { runCommand, useLauncher } from "./run.js";
import { runVaultTui } from "./companion.js";

interface Output {
  print(line: string): void;
  fail(message: string, code?: number): number;
  version?: string;
  standalone?: boolean;
}

/** Both distributions enter through this boundary. No Manager code is loaded. */
export async function runVault(argv: string[], { print, fail, version, standalone }: Output) {
  const [command, ...args] = argv;
  if (command === "run") return runCommand(args, fail);
  if (command === "add") {
    if (args.length < 1 || args.length > 2) return fail("Use add <public-alias> [generic|brave-search]");
    if (!process.stdin.isTTY || !process.stderr.isTTY) return fail("Open an interactive terminal to enter a key.");
    const status = await saveFromPrompt(args[0]!, args[1] ?? "generic", terminalPrompt);
    if (status !== "saved") return fail(inputMessages[status], 1);
    print(inputMessages[status]);
    return 0;
  }
  if (args.length) return fail("Unexpected arguments. Never pass key values on the command line.");
  if (command === "tui") {
    try { await runVaultTui(); return 0; }
    catch { return fail("Use an interactive terminal and run only one Vault TUI per user."); }
  }
  if (command === "doctor") {
    const store = new VaultStore(dataRoot());
    const { backend, available } = store.status();
    const method = deviceMethod(process.platform);
    const verification = method ? await checkDevice(new AbortController().signal, true) : "unsupported";
    const tlsVerification = process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0";
    const fix = verification === "tools-required" ? "Install Apple Command Line Tools with xcode-select --install, then retry."
      : verification === "build-failed" ? "Check Apple Command Line Tools and the private cache in ~/Library/Caches/ai.agent-connector.vault.auth, then retry." : undefined;
    print(JSON.stringify({ backend, available, method, verification, fix, browser: canOpenBrowser(), tlsVerification }));
    return available && (!method || verification === "available") && tlsVerification ? 0 : 1;
  }
  if (command === "lock") {
    if (!deviceMethod(process.platform)) return fail("Device locking is unavailable on this platform.", 1);
    new VaultStore(dataRoot()).lockAll();
    print("Locked all Vault sessions using this data directory.");
    return 0;
  }
  if (command && command !== "--no-open" && command !== "mcp") {
    return fail("Unknown Vault command. Use --help for available commands.");
  }
  if (standalone) useLauncher("agent-vault");
  else useLauncher("agent-connector", " vault");
  const app = await startLocalHttp({
    mode: command === "mcp" ? "vault-mcp" : "vault",
    open: canOpenBrowser() ? openBrowser : undefined,
  });
  if (app.requests) {
    try { await serveStdio("agent-vault", app.requests.tools(), { version }); }
    finally { app.close(); }
    return 0;
  }
  print("Local Agent Vault · Keep the link private. Ctrl+C to stop.");
  if (!command && canOpenBrowser()) {
    try { await openBrowser(app.url); return 0; }
    catch { /* Fall back to a private link on the user's terminal. */ }
  }
  print(app.url);
  return 0;
}
