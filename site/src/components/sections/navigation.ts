import { Activity, BookText, Code2, KeyRound, LayoutGrid, Monitor, Network, Newspaper, Plug, Sparkles } from "lucide-react";

export const audiences = [
  {
    id: "users", label: "For users", to: "/users",
    links: [
      { to: "/users", label: "Overview", icon: LayoutGrid },
      { to: "/users/manager", label: "Harness Manager", icon: Monitor },
      { to: "/users/vault", label: "Agent Vault", icon: KeyRound },
      { to: "/users/mcp", label: "MCP setup", icon: Plug },
    ],
  },
  {
    id: "developers", label: "For developers", to: "/developers",
    links: [
      { to: "/developers", label: "Overview", icon: LayoutGrid },
      { to: "/docs/dev", label: "SDK reference", icon: Code2 },
      { to: "/wizard", label: "Wizard", icon: Sparkles },
      { to: "/telemetry", label: "Telemetry", icon: Activity },
    ],
  },
];
export const referenceLinks = [
  { to: "/docs", label: "Docs", icon: BookText },
  { to: "/coverage", label: "Coverage", icon: LayoutGrid },
];
export const moreLinks = [
  { to: "/agents", label: "Agents", icon: Network },
  { to: "/blog", label: "Blog", icon: Newspaper },
];

export const navigationGroups = [
  ...audiences,
  { id: "resources", label: "Resources", links: [...referenceLinks, ...moreLinks] },
];
