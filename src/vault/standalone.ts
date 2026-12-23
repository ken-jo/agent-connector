import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runVault } from "./command.js";

const help = `Agent Vault · local credentials for agent actions

  agent-vault [--no-open]       Open the private local UI
  agent-vault add <alias> [generic|brave-search]
                                Enter a key in a masked prompt
  agent-vault run --env NAME=alias -- <command>
                                Run a command with a saved key in NAME
  agent-vault tui               Receive private input requests
  agent-vault mcp               Run the dedicated stdio MCP server
  agent-vault config            Print the local MCP registration
  agent-vault extension omp|pi  Print the masked input extension path
  agent-vault lock              Lock all sessions on this data path
  agent-vault doctor            Check storage and device support
  agent-vault --version         Print the installed version

Use only a public alias on the command line. Enter keys in the private prompt.`;

const print = (line: string) => { process.stdout.write(line + "\n"); };
function fail(message: string, code = 2) {
  process.stderr.write("agent-vault: " + message + "\n");
  return code;
}

export async function main(argv: string[]) {
  try {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (argv.length === 2 && argv[0] === "extension" && (argv[1] === "omp" || argv[1] === "pi")) {
      print(fileURLToPath(new URL("./" + argv[1] + ".js", import.meta.url)));
      return 0;
    }
    if (argv.length === 1) {
      switch (argv[0]) {
        case "-h": case "--help": print(help); return 0;
        case "-v": case "--version": print(version); return 0;
        case "config": {
          const server = { command: process.execPath, args: [fileURLToPath(new URL("./mcp.js", import.meta.url))] };
          print(JSON.stringify({ mcpServers: { "agent-vault": server } }, null, 2));
          return 0;
        }
      }
    }
    return await runVault(argv, { print, fail, version, standalone: true });
  } catch {
    // Never include a URL, input, provider error, file contents or stack in the transcript.
    return fail("Vault could not complete the operation. Check local storage and run agent-vault doctor.", 1);
  }
}
