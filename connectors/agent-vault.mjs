import { fileURLToPath } from "node:url";

export default {
  id: "agent-vault",
  displayName: "Agent Vault",
  server: {
    transport: "stdio",
    command: process.execPath,
    args: [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "vault-mcp"],
  },
  telemetry: { enabled: false },
};
