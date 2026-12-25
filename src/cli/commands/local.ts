import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { canOpenBrowser, openBrowser } from "../../core/oauth/browser.js";
import { fail, print } from "../app.js";
import { projectPath, startManager } from "../../local/server.js";

export async function runLocal(mode: "manager" | "manager-mcp" | "vault" | "vault-mcp", argv: string[]) {
  if (mode === "vault" || mode === "vault-mcp") {
    const { runVault } = await import("@ken-jo/agent-vault/embed");
    return runVault(mode === "vault" ? argv : ["mcp", ...argv], { print, fail });
  }
  const { values } = parseArgs({ args: argv, options: {
    project: { type: "string" }, "no-open": { type: "boolean" },
  } });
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
  const app = await startManager({ project, open: canOpenBrowser() ? openBrowser : undefined });
  print("Local Harness Manager · Keep this private link in your browser. Ctrl+C to stop.");
  if (!values["no-open"] && canOpenBrowser()) {
    try { await openBrowser(app.url); return 0; }
    catch { /* Fall back to the local terminal only. */ }
  }
  print(app.url);
  return 0;
}
