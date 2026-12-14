import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { canOpenBrowser, openBrowser } from "../../core/oauth/browser.js";
import { fail, print } from "../app.js";
import { projectPath, startLocal } from "../../local/server.js";

export async function runLocal(mode: "manager" | "manager-mcp" | "vault" | "vault-mcp", argv: string[]) {
  if (mode === "vault" && argv[0] === "tui") {
    if (argv.length !== 1) return fail("Use vault tui");
    const { runVaultTui } = await import("../../vault/companion.js");
    try { await runVaultTui(); return 0; }
    catch { return fail("Use an interactive terminal and run only one Vault TUI per user."); }
  }
  if (mode === "vault" && argv[0] === "add") {
    if (argv.length < 2 || argv.length > 3) return fail("Use vault add <public-alias> [generic|brave-search]");
    if (!process.stdin.isTTY || !process.stderr.isTTY) return fail("Open an interactive terminal to enter a key.");
    const { terminalPrompt } = await import("../../sdk/private-input.js");
    const { saveFromPrompt, inputMessages } = await import("../../vault/terminal.js");
    const status = await saveFromPrompt(argv[1]!, argv[2] ?? "generic", terminalPrompt);
    if (status !== "saved") return fail(inputMessages[status], 1);
    print(inputMessages[status]);
    return 0;
  }
  const { values } = parseArgs({ args: argv, options: {
    project: { type: "string" }, "no-open": { type: "boolean" },
  } });
  if (mode.startsWith("vault") && values.project !== undefined) return fail("Vault is scoped to the current OS user.");
  if (mode.endsWith("-mcp") && values["no-open"]) return fail("--no-open is for interactive UI commands only.");
  let project: string | undefined;
  if (values.project !== undefined) {
    try { project = projectPath(resolve(values.project)); }
    catch { return fail("Choose an existing project directory."); }
  }
  if (mode === "manager-mcp") {
    const { runManagerMcp } = await import("../../manager/mcp.js");
    await runManagerMcp(project);
    return 0;
  }
  const app = await startLocal({ mode, project, open: canOpenBrowser() ? openBrowser : undefined });
  if (mode === "vault-mcp") {
    try {
      const { serveStdio } = await import("../../manager/stdio.js");
      await serveStdio("agent-vault", app.requests!.tools());
    } finally { app.close(); }
    return 0;
  }
  print("Local " + (mode === "manager" ? "Harness Manager" : "Agent Vault") + " · Keep this private link in your browser. Ctrl+C to stop.");
  if (!values["no-open"] && canOpenBrowser()) {
    try { await openBrowser(app.url); return 0; }
    catch { /* Fall back to the local terminal only. */ }
  }
  print(app.url);
  return 0;
}
