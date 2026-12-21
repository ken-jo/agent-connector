import { fileURLToPath } from "node:url";

// Installed alongside the standalone CLI. No dependency on the family package.
export default {
  id: "agent-vault",
  displayName: "Agent Vault",
  server: {
    transport: "stdio",
    command: process.execPath,
    args: [fileURLToPath(new URL("./dist/mcp.js", import.meta.url))],
  },
  telemetry: { enabled: false },
};
