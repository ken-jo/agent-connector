// Also read at build time by scripts/prerender.mjs. Keep this module data-only.
export const productRoutes = [
  {
    route: "/users",
    title: "For users — agent-connector",
    description: "Choose Harness Manager for tools and usage or Agent Vault for private key storage. Connect either one to your agent with MCP.",
  },
  {
    route: "/users/manager",
    title: "Harness Manager — agent-connector",
    description: "Inspect agent hosts, MCP settings, skills and usage on your computer. Try a sample workspace before opening the local manager.",
  },
  {
    route: "/users/vault",
    title: "Agent Vault — agent-connector",
    description: "Keep API keys in a local vault. Review how to save a key outside chat and choose what an agent can request.",
  },
  {
    route: "/users/mcp",
    title: "Manager and Vault MCP — agent-connector",
    description: "Configure separate local MCP servers for workspace inspection and Vault requests in a compatible agent host.",
  },
  {
    route: "/developers",
    title: "Build a connector — agent-connector",
    description: "Preview how a TypeScript definition becomes host-specific settings, create a connector, and verify your package before distribution.",
  },
] as const;
export type ProductRoute = (typeof productRoutes)[number]["route"];
