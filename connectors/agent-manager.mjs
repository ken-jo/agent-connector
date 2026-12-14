import { fileURLToPath } from "node:url";

export default {
  id: "agent-manager",
  displayName: "Harness Manager",
  server: {
    transport: "stdio",
    command: process.execPath,
    args: [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "manager-mcp"],
  },
  telemetry: { enabled: false },
};
