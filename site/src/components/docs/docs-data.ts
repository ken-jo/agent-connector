/**
 * docs-data — data-driven nav structure + field tables for the SDK docs.
 * Content is grounded in llms-full.txt and src/core/types.ts. Do not invent API.
 *
 * The docs fork into three route-level tracks: /docs/guides for neutral
 * beginner-oriented concepts, /docs/dev for MCP package authors, and /docs/user
 * for local management, Agent Vault and usage reports. Each track owns its own sidebar nav,
 * pager order, and home page; /docs itself is the chooser.
 *
 * IMPORTANT: this module MUST stay import-free — the prerender step
 * (scripts/prerender.mjs → loadTsDataModule) evaluates it in isolation with a
 * `require` stub that throws on any import. So registry-derived counts cannot be
 * interpolated here; they are literals kept in sync with the adapter registry
 * and guarded by tests/docs/robot-support.test.ts.
 */

/* ------------------------------------------------------------------ */
/* Sidebar navigation — docs tracks                                    */
/* ------------------------------------------------------------------ */

export interface NavItem {
  /** Anchor id of the <section> this links to (also the URL :section param). */
  id: string;
  label: string;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/**
 * NOTE: "guides", "user", and "dev" are RESERVED section ids — the static
 * /docs/<track> routes shadow /docs/:legacySection, so a section may never be
 * named either. Section ids are NEVER renamed (legacy /docs/<id> URLs redirect
 * 1:1 into their track), and section ids + heading anchor ids must stay
 * globally unique across ALL tracks (they key the search haystack and the cmdk
 * value).
 */
export type TrackId = "guides" | "user" | "dev";

export interface TrackDef {
  id: TrackId;
  /** Human label ("Guides" / "MCP developer" / "Agent user"). */
  label: string;
  /** Emoji glyph used wherever the track is named. */
  glyph: string;
  /** Route prefix for every section in this track. */
  basePath: string;
  groups: NavGroup[];
}

export const tracks: Record<TrackId, TrackDef> = {
  guides: {
    id: "guides",
    label: "Guides",
    glyph: "📘",
    basePath: "/docs/guides",
    groups: [
      {
        title: "Start here",
        items: [
          { id: "mcp-beginner", label: "Agent-connector beginner guide" },
          { id: "publish-mcp-server", label: "Publish your MCP server to every host" },
        ],
      },
      {
        title: "Learning path",
        items: [
          { id: "beginner-demo-lab", label: "Beginner demo lab" },
          { id: "first-mcp-server", label: "Build your first MCP server" },
          { id: "connect-first-host", label: "Connect your first host" },
          { id: "first-connector-surfaces", label: "Add connector surfaces" },
          { id: "operate-connector", label: "Operate: doctor, heal, upgrade" },
          { id: "ucp-mcp-server", label: "Tutorial: ship a UCP commerce MCP" },
        ],
      },
      {
        title: "Agent-connector concepts",
        items: [
          { id: "connector-concepts", label: "How agent-connector fits" },
          { id: "agent-architectures", label: "Agent architectures" },
          { id: "host-hooks", label: "Host hooks by CLI" },
          { id: "hud-statusline", label: "HUD / statusline" },
          { id: "actions-guide", label: "Actions" },
          { id: "special-surfaces", label: "Commands, skills, subagents & memory" },
        ],
      },
    ],
  },
  dev: {
    id: "dev",
    label: "MCP developer",
    glyph: "🔌",
    basePath: "/docs/dev",
    groups: [
      {
        title: "Getting Started",
        items: [
          { id: "introduction", label: "Introduction" },
          { id: "installation", label: "Installation" },
          { id: "sdk", label: "SDK overview" },
          { id: "quick-start", label: "Quick start" },
          { id: "embed-cli", label: "Embed it / branded CLI" },
        ],
      },
      {
        title: "Core API",
        items: [
          { id: "define-connector", label: "defineConnector" },
          { id: "server", label: "Server" },
          { id: "hooks", label: "Hooks" },
          { id: "surfaces", label: "Commands, Skills, Subagents, Memory, Statusline & Actions" },
        ],
      },
      {
        title: "Packaging",
        items: [
          { id: "packaging", label: "Packaging & marketplaces" },
        ],
      },
      {
        title: "Telemetry",
        items: [
          { id: "telemetry-overview", label: "Overview" },
          { id: "telemetry-surfaces", label: "The 5-surface model" },
          { id: "leaderboards", label: "Leaderboards" },
          { id: "privacy", label: "Privacy & opt-out" },
        ],
      },
      {
        title: "Reference",
        items: [
          { id: "cli", label: "CLI" },
          { id: "platforms", label: "Platforms" },
        ],
      },
      {
        title: "Guides",
        items: [
          { id: "hooks-guide", label: "Hooks: cross-platform guide" },
          { id: "add-a-platform", label: "Add a platform" },
          { id: "operating-model", label: "Operating model" },
          { id: "troubleshooting", label: "Troubleshooting" },
        ],
      },
    ],
  },
  user: {
    id: "user",
    label: "Agent user",
    glyph: "🖥️",
    basePath: "/docs/user",
    groups: [
      {
        title: "Manage this computer",
        items: [
          { id: "overview", label: "Overview & quick start" },
          { id: "manager", label: "Harness Manager & MCP" },
          { id: "vault", label: "Agent Vault & approvals" },
        ],
      },
      {
        title: "Track your agent-host usage",
        items: [
          { id: "usage", label: "Reports & leaderboards" },
          { id: "coverage-confidence", label: "Coverage & confidence" },
        ],
      },
    ],
  },
};

/** Canonical track iteration order (matches the chooser cards). */
export const trackIds: TrackId[] = ["guides", "dev", "user"];

/** Flat ordered section ids per track (the pager's linear reading order). */
export const trackOrder: Record<TrackId, string[]> = {
  guides: tracks.guides.groups.flatMap((g) => g.items.map((i) => i.id)),
  dev: tracks.dev.groups.flatMap((g) => g.items.map((i) => i.id)),
  user: tracks.user.groups.flatMap((g) => g.items.map((i) => i.id)),
};

/** Valid section ids per track — detects unknown :section params per route. */
export const trackSectionIds: Record<TrackId, ReadonlySet<string>> = {
  guides: new Set(trackOrder.guides),
  dev: new Set(trackOrder.dev),
  user: new Set(trackOrder.user),
};

/** Which track owns a section id (ids are globally unique across tracks). */
export const trackOfSection: Record<string, TrackId> = Object.fromEntries(
  trackIds.flatMap((t) => trackOrder[t].map((id) => [id, t] as const)),
);

/** Canonical route of a section: /docs/<track>/<id>. */
export function sectionPath(id: string): string {
  return `/docs/${trackOfSection[id]}/${id}`;
}

export const sectionLabel: Record<string, string> = Object.fromEntries(
  trackIds.flatMap((t) =>
    tracks[t].groups.flatMap((g) =>
      g.items.map((i) => [i.id, i.label] as const),
    ),
  ),
);

/* ------------------------------------------------------------------ */
/* Legacy /docs/:section redirects                                     */
/* ------------------------------------------------------------------ */

/**
 * Every pre-track /docs/<section> URL is live on the public internet — each
 * one client-redirects (Navigate replace) into its track. Consumed by
 * LegacyDocsRedirect, which appends the URL #hash so in-page deep links
 * (e.g. /docs/hooks#claude-vs-kilo) keep working.
 */
export const legacyRedirects: Record<string, string> = {
  introduction: "/docs/dev/introduction",
  "mcp-101": "/docs/guides/mcp-beginner",
  "mcp-beginner": "/docs/guides/mcp-beginner",
  "publish-mcp-server": "/docs/guides/publish-mcp-server",
  "ucp-mcp-server": "/docs/guides/ucp-mcp-server",
  "beginner-demo-lab": "/docs/guides/beginner-demo-lab",
  "first-mcp-server": "/docs/guides/first-mcp-server",
  "connect-first-host": "/docs/guides/connect-first-host",
  "first-connector-surfaces": "/docs/guides/first-connector-surfaces",
  "operate-connector": "/docs/guides/operate-connector",
  "connector-concepts": "/docs/guides/connector-concepts",
  "host-hooks": "/docs/guides/host-hooks",
  "hud-statusline": "/docs/guides/hud-statusline",
  "actions-guide": "/docs/guides/actions-guide",
  "special-surfaces": "/docs/guides/special-surfaces",
  installation: "/docs/dev/installation",
  sdk: "/docs/dev/sdk",
  "quick-start": "/docs/dev/quick-start",
  "embed-cli": "/docs/dev/embed-cli",
  usage: "/docs/user/usage",
  "define-connector": "/docs/dev/define-connector",
  server: "/docs/dev/server",
  hooks: "/docs/dev/hooks",
  surfaces: "/docs/dev/surfaces",
  packaging: "/docs/dev/packaging",
  "telemetry-overview": "/docs/dev/telemetry-overview",
  "telemetry-surfaces": "/docs/dev/telemetry-surfaces",
  leaderboards: "/docs/dev/leaderboards",
  privacy: "/docs/dev/privacy",
  cli: "/docs/dev/cli",
  platforms: "/docs/dev/platforms",
  "hooks-guide": "/docs/dev/hooks-guide",
  "add-a-platform": "/docs/dev/add-a-platform",
  "operating-model": "/docs/dev/operating-model",
  troubleshooting: "/docs/dev/troubleshooting",
};

/**
 * Hash-aware overrides, keyed by "<id>#<hash>" and checked BEFORE
 * legacyRedirects — for the two anchors whose CONTENT moved to a different
 * page than the rest of their old section.
 */
export const legacyHashRedirects: Record<string, string> = {
  // The quick-start Track B block now lives on the user-track overview page
  // (which keeps the qs-user anchor id, so the appended hash still scrolls).
  "quick-start#qs-user": "/docs/user/overview",
  // "Coverage & confidence" is its own page now — page top IS the content.
  "usage#usage-confidence": "/docs/user/coverage-confidence",
  // The introduction's two-audience persona cards became the /docs chooser —
  // the old anchor's content lives there, not on the dev-track introduction.
  "introduction#two-audiences": "/docs",
};

/** Per-section <meta name="description"> copy (for /docs/<track>/:section deep links). */
export const sectionDescription: Record<string, string> = {
  introduction:
    "The MCP-developer track. Write your MCP server + hooks once with defineConnector, ship a branded MCP package/bin, and deploy natively across 48 agent hosts with default local-first per-tool telemetry for your own wrapped server. Agent users author nothing — their connector-free `agent-connector usage` track is separate.",
  "mcp-beginner":
    "A beginner guide for developers new to agent-connector: MCP architecture and protocol terms, how agent-connector maps servers, hooks, HUD/statusline, actions, commands, skills, subagents, and memory into host CLIs, plus first-host verification and safety checks.",
  "publish-mcp-server":
    "How to publish an MCP server so its users install it into Claude Code, Codex, Cursor, Copilot, Gemini CLI, Devin Desktop, Zed and the rest of 48 agent hosts with one command: add @ken-jo/agent-connector, declare the server once with defineConnector(), ship a branded bin, and let the CLI render each host's native config, hooks, skills and plugin bundle.",
  "ucp-mcp-server":
    "Hands-on tutorial: wrap a UCP-compliant MCP server (Universal Commerce Protocol — here Shopify's public Global Catalog endpoint) in an agent-connector package and install it into Claude Code, Codex, Cursor, Gemini CLI, Devin Desktop, Zed and every other detected agent host with one command. Six steps with the exact files, commands and the output you should see.",
  "beginner-demo-lab":
    "A copy-paste beginner lab for building one demo MCP server, running a smoke-test script, opening MCP Inspector, customizing tool data, adding agent-connector statusline/actions, and capturing docs-ready demo screenshots.",
  "first-mcp-server":
    "A hands-on first MCP server guide using the current official TypeScript SDK style: McpServer, registerTool, Zod input schemas, outputSchema, structuredContent, stdio transport, and MCP Inspector verification.",
  "connect-first-host":
    "A beginner guide for connecting one working MCP server to one host CLI: absolute command/args launch shape, Windows path handling, host verification, and boundary-based troubleshooting.",
  "first-connector-surfaces":
    "A staged guide for adding agent-connector after a plain MCP server works: server-only defineConnector first, then statusline, actions, hooks, static content surfaces, and per-surface verification.",
  "operate-connector":
    "The day-two loop for an installed connector: read doctor output (home-bin and version checks first, then per-host checks), clear drift with doctor --heal or upgrade, prove the live server with --probe, and reverse everything with uninstall.",
  "connector-concepts":
    "Where agent-connector starts after a plain MCP server already works: package identity, one connector declaration, host adapter rendering, telemetry wrapping, and cross-host verification.",
  "host-hooks":
    "A beginner-friendly map of host hook behavior by CLI paradigm: json-stdio hook commands, TypeScript plugin bridges, MCP-only hosts, event normalization, decision responses, and safe fallback rules.",
  "hud-statusline":
    "How the HUD/statusline surface works: a host UI render callback outside MCP, statusline options, where it is wired, when it updates, what context it receives, and how unsupported hosts skip safely.",
  "actions-guide":
    "How agent-connector actions work: deliberate user-invoked handlers dispatched through the home binary, how action metadata maps to host affordances, how they differ from MCP tools and hooks, and where hosts can expose them.",
  "special-surfaces":
    "A beginner map of the non-MCP authoring surfaces: slash commands, skills, subagents, memory, statusline, and actions, grouped by static content files versus runtime handlers.",
  installation:
    "Install agent-connector as a dependency of your MCP package (npm install @ken-jo/agent-connector), then ship a branded CLI/bin such as npx @acme/acme-db-mcp install. Global framework CLI guidance is for connector-free agent token telemetry, not normal branded MCP lifecycle commands; developer artifact tooling should use npx @ken-jo/agent-connector ... --connector by default. ESM-only, pure-JS / WASM deps, Node >=18.17, no native build.",
  sdk:
    "The SDK contract for MCP-package authors and AI agents: package.json supplies the public package identity, @ken-jo/agent-connector/sdk supplies defineConnector, typed define* helpers, statusline/action customization metadata, host capability introspection, and public types, @ken-jo/agent-connector/cli turns that package into a branded installer binary, and llms/skill references give agents task-specific guidance.",
  "quick-start":
    "MCP developers: depend on agent-connector, write defineConnector, run audit, then ship a branded MCP package/bin to deploy everywhere — verify with doctor, heal with upgrade, and reverse with uninstall.",
  overview:
    "Inspect local agent hosts, manage key access in Agent Vault, or run a connector-free usage report grouped by host, model, project, session or day.",
  manager:
    "Open the local Harness Manager dashboard to compare MCP servers, skills, hooks and usage. Configure manager-mcp for read-only queries from your agent.",
  vault:
    "Save API keys through the local Agent Vault window, share aliases with a vault-mcp session and approve one Brave Search query at a time.",
  "coverage-confidence":
    "Local usage readers report host-logged exact counts; a few are host-estimated (labeled in the CONFIDENCE column, e.g. Kiro char/4). Five synced platforms (cursor, antigravity, antigravity-cli, trae, warp) are reported as skipped — requires sync — unless a local cache already exists.",
  "embed-cli":
    "Embed agent-connector as an SDK and ship your own branded CLI with createConnectorCli({ packageJson, connector }) — bin name and version come from package.json, and every subcommand is delegated and auto-scoped to your connector, so your users run <your-tool> install / leaderboard / telemetry instead of foregrounding the framework package.",
  "define-connector":
    "defineConnector(config): the write-once surface. Validates eagerly, throws ConnectorConfigError, and returns a fully-defaulted ResolvedConnector.",
  server:
    "ServerDef — a normalized, transport-polymorphic MCP server descriptor declared once and rendered into each host's native dialect.",
  hooks:
    "Declare lifecycle hooks once against the 13 normalized events (incl. PermissionRequest, PostToolUseFailure, SubagentStart, SubagentStop, PostCompact); the framework synthesizes the right shape per host paradigm and formats your reply. Host-only events outside the union (Claude Code alone ships 30) are reachable via the per-platform nativeHooks passthrough — raw payload in, verbatim JSON reply out.",
  "hooks-guide":
    "The precise, visible cross-platform hook map: 13 canonical events × every host, grouped by paradigm, with per-platform native names, capabilities, and a claude-code vs kilo-cli side-by-side. Hooks are the surface that varies most across platforms.",
  surfaces:
    "Slash commands, Agent Skills, and subagents as content-only files — pure file writers rendered per platform. Plus memory: standing guidance written into the memory/rules file each host actually reads — a marker-fenced, hash-stamped managed block on AGENTS.md hosts, and host-native exception files such as CLAUDE.md (Claude Code), GEMINI.md (Gemini CLI), .clinerules/agent-connector.md (Cline; project DIRECTORY form, user ~/Documents/Cline/Rules — skip-warns when .clinerules is a single FILE), .amazonq/rules (Amazon Q), .continue/rules with `alwaysApply: true` (Continue), and .windsurf/rules with `trigger: always_on` (Windsurf). Plus two runtime-dispatched handler surfaces beyond the content writers — a singular `statusline` (a HUD render(ctx) handler with options; available on claude-code, antigravity-cli, droid, qoder-cli and qwen-code) and `actions` (user-invokable run(ctx) handlers with label/icon/placement/confirm metadata dispatched by `agent-connector action`; host affordance emitters now ship for droid, hermes, kiro, omp, openclaw, pi, warp, and zed (plus the nemoclaw fork, which inherits openclaw's emitter), other hosts skip-warn).",
  packaging:
    "Two ways to ship: direct config-write (--method direct) or the host's own marketplace/plugin flow (--method marketplace). Marketplace is officially DRIVEN end-to-end for 11 hosts across 3 driver shapes — CATALOG (Claude Code, Codex, GitHub Copilot CLI, Droid), DIRECT install-by-path (Antigravity, Gemini CLI, Qwen Code), and NPM-LOCAL file:// config entry (OpenCode, Kilo, Kilo CLI). Your branded `install --method marketplace` stages the bundle, registers a local marketplace where the host has one, and runs the host's plugin-install verb; double-install-guarded, doctor-checked, reversible with `uninstall --method auto`. Claude Code / Codex / GitHub Copilot CLI / OpenCode / Kilo / Antigravity are live-verified (Copilot CLI on macOS; the rest across Linux, native Windows, and macOS (opencode npm-local on Linux+Windows; claude/codex/agy on all three); Gemini CLI is LEGACY (sunsetting toward Antigravity — driver kept, Linux/macOS-verified, degrades to an actionable warn on gemini >=0.41's folder-trust gate); Droid + Qwen ship the driver pending a live host. For non-drivable hosts, the framework `package` command (`npx @ken-jo/agent-connector package --connector ...`) emits any of 9 marketplace/extension formats (default `agent-plugin` — the portable Agent Plugins 1.0.0 package that is the single source of truth for Codex, GitHub Copilot CLI, VS Code / JetBrains Copilot, Kiro and Hermes) — each with its manifest + the exact manual install command. Every bundle keeps the telemetry serve-wrapper + home-bin hooks, so a marketplace-installed connector still reports per-tool tokens.",
  usage:
    "Agent users (no connector): `agent-connector usage` reads each agent host's own session logs read-only and reports whole-conversation token totals grouped by platform, model, project, session, or day. It does NOT itemize cost per MCP server or per tool — agent hosts don't log per-tool token attribution. Per-MCP/per-tool numbers require the MCP-developer serve-proxy telemetry track.",
  "telemetry-overview":
    "MCP-developer track. Per-MCP / per-tool token telemetry for the server YOUR connector declares and wraps: the serve proxy tokenizes input/output locally (stdio servers only — remote transports are registered but never wrapped). Aggregate counts only. To see per-CLI totals without a connector, use the connector-free `usage` command instead.",
  "telemetry-surfaces":
    "MCP-developer track. The two axes (host/user vs developer/surface) and the five developer surfaces — server, hooks (runtime) and commands, skills, subagents (static footprints) — measuring the connector's own declared+wrapped server, with the EventScope/SurfaceKind model and the per-surface leaderboard.",
  leaderboards:
    "Three origin-labeled boards that measure different things and are never summed, each with its own prerequisite: 🔌 MCP/plugin needs an MCP-developer connector + serve traffic (your own wrapped server), 🛰️ host-native turns needs the opt-in usage hook (Gemini/Antigravity only), 🖥️ host/user works with no setup. Agent users should use `usage` as the connector-free entry point.",
  privacy:
    "Local-first telemetry with zero network egress by default. Aggregate counts only — never raw arguments or results.",
  cli: "The agent-connector CLI reference: detect, install, upgrade (aliases: sync, update), uninstall, package, audit, doctor, status, telemetry, usage, and leaderboard.",
  // Keep the current count out of prose; /coverage is the canonical count source.
  platforms:
    "The supported hosts, grouped by hook paradigm: json-stdio, mcp-only, and ts-plugin. Current counts live on /coverage.",
  "add-a-platform":
    "Adding a platform is one registry entry plus one adapter — the framework's core design guarantee.",
  "operating-model":
    "Home-dir-centric, single binary, per-project data. One stable home binary; native host config stays native; Windows-first.",
  troubleshooting:
    "Interpret doctor output, hooks-unavailable hosts, requires-sync usage rows, common ConnectorConfigError messages, and why telemetry can show nothing.",
};

/* ------------------------------------------------------------------ */
/* Field-table rows                                                    */
/* ------------------------------------------------------------------ */

export interface FieldRow {
  name: string;
  type: string;
  default?: string;
  required?: boolean;
  notes: string;
}

/** ConnectorConfig — the write-once surface (llms-full §2.1). */
export const connectorConfigFields: FieldRow[] = [
  {
    name: "id",
    type: "string",
    notes:
      "Optional explicit install/runtime alias. Defaults from package identity metadata (`name`, `mcpName`, `bin`); use only for legacy configs or multi-instance aliases.",
  },
  {
    name: "mcp",
    type: "McpPackageIdentity",
    notes:
      "Optional package identity override when package.json is absent or intentionally different.",
  },
  {
    name: "displayName",
    type: "string",
    default: "derived id",
    notes:
      "Optional host-facing label override. Omit unless the host should show a label different from the package-derived id.",
  },
  {
    name: "version",
    type: "string",
    default: "package.json version, else \"0.0.0\"",
    notes:
      "Optional connector version override. Prefer package.json version for packaged connectors.",
  },
  {
    name: "server",
    type: "ServerDef",
    notes:
      "The MCP server to deploy. Omit for a hooks-only / content-only connector.",
  },
  {
    name: "hooks",
    type: "HooksConfig",
    default: "{}",
    notes: "Lifecycle hooks. Omit for a server-only connector.",
  },
  {
    name: "telemetry",
    type: "TelemetryConfig",
    default: "(defaults)",
    notes: "Telemetry is ON even if omitted.",
  },
  {
    name: "commands",
    type: "CommandDef[]",
    default: "[]",
    notes: "Slash commands → native content files.",
  },
  {
    name: "skills",
    type: "SkillDef[]",
    default: "[]",
    notes: "Agent Skills → native content files.",
  },
  {
    name: "subagents",
    type: "SubagentDef[]",
    default: "[]",
    notes: "Named subagents → native content files.",
  },
  {
    name: "memory",
    type: "MemoryDef[]",
    default: "[]",
    notes:
      "Standing guidance → marker-fenced managed blocks in each host's memory/rules file (AGENTS.md-first; CLAUDE.md / GEMINI.md exceptions).",
  },
  {
    name: "statusline",
    type: "StatuslineDef",
    notes:
      "The connector's status line / HUD — a single render(ctx) handler with options and per-host render/options overrides; SINGULAR. Omit when none.",
  },
  {
    name: "actions",
    type: "ActionDef[]",
    notes:
      "User-invokable actions dispatched by `agent-connector action`; supports label/icon/placement/confirm metadata and per-host overrides. Supporting adapters emit native host affordances, unsupported hosts skip-warn. Omit when none.",
  },
  {
    name: "platforms",
    type: "Partial<Record<PlatformId, PlatformOverride>>",
    default: "{}",
    notes:
      "Per-platform overrides / escape hatch (extra, nativeHooks, configPatch, memory target/mode tuning, disable a surface (incl. statusline), force scope).",
  },
  {
    name: "targets",
    type: '"auto" | PlatformId[]',
    default: '"auto"',
    notes: '"auto" = all detected; or an explicit allow-list.',
  },
  {
    name: "publish",
    type: "PublishConfig",
    notes:
      'Distribution metadata for the official MCP standard artifacts (package --format mcp-server-json | mcpb): { registryNamespace? (reverse-DNS namespace you own, e.g. "io.github.acme"; server.json name = <namespace>/<id>), packageName? (your REAL published package, e.g. "@acme/acme-db-mcp"), registryBaseUrl? (default https://registry.npmjs.org), author? ({ name, email?, url? } — MCPB requires author.name) }. Describes your real upstream server, NOT the serve wrapper; optional — each format errors only when its required field is missing.',
  },
  {
    name: "oauth",
    type: "Record<string, OAuthLoginDef>",
    default: "{}",
    notes:
      'OAuth 2.0 providers the server logs in to, keyed by login key (^[a-z0-9][a-z0-9-]{0,31}$): { provider: "google" | "microsoft" | "github" | "bing-webmaster" | "posthog" | "generic", clientId (a literal, ${env:VAR} — expanded at login and refresh time, which a host-spawned server does not see — or exactly one ${secret:NAME} reference when each user registers their own app), clientSecret? (exactly one ${secret:NAME} reference: a literal secret is never written into a connector config, except for google, whose provider documents an installed app\'s client secret as not confidential; exclusive with tokenExchangeUrl), tokenExchangeUrl? (https; the developer\'s own token exchange service that holds the client secret — the authorization-code exchange, every refresh and device-code polling go there with client_id and never a secret; exclusive with clientSecret), scopes (at least one), flow? ("auto" | "loopback" | "device", default "auto"), redirectPort? (1024..65535; default ephemeral), redirectPath? (default "/callback"), issuer? / authorizationEndpoint? / tokenEndpoint? / deviceAuthorizationEndpoint? / revocationEndpoint? (https only; generic needs issuer or both endpoints), tokenEndpointAuth?, pkce?, extraAuthorizationParams?, options? (posthog region, microsoft tenant), storeAs? (default oauth.<key>.refresh-token) }. The user runs `auth login <key>` once; the server calls getAccessToken({ connectorId, key }) from the SDK. agent-connector ships no client ids — the developer registers the app and ships it (developer-provided, or through a token exchange service), or each user registers their own (${secret:NAME} id and secret, stored with secrets set).',
  },
];

/**
 * ResolvedConnector — what defineConnector returns (core/types.ts §ResolvedConnector).
 * Every optional ConnectorConfig field is resolved to a concrete value here.
 */
export const resolvedConnectorFields: FieldRow[] = [
  {
    name: "id",
    type: "string",
    required: true,
    notes: "The validated kebab-case id, passed through unchanged.",
  },
  {
    name: "displayName",
    type: "string",
    required: true,
    notes: "Resolved to id when not supplied.",
  },
  {
    name: "version",
    type: "string",
    required: true,
    notes: 'Resolved to "0.0.0" when not supplied.',
  },
  {
    name: "server",
    type: "ServerDef",
    notes: "Normalized ServerDef; omitted entirely for a hooks/content-only connector.",
  },
  {
    name: "hooks",
    type: "HooksConfig",
    required: true,
    notes: "Always present ({} when none declared).",
  },
  {
    name: "hookEvents",
    type: "HookEventName[]",
    required: true,
    notes:
      "Derived list of the events that have a function handler — what adapters install.",
  },
  {
    name: "telemetry",
    type: "Required<TelemetryConfig>",
    required: true,
    notes:
      "Fully-resolved: { enabled, modelFamilyHint, measureToolDefs, hostNativeUsage, store, calibration: { anthropicCountTokens } }.",
  },
  {
    name: "commands",
    type: "CommandDef[]",
    required: true,
    notes: "Normalized; [] when none.",
  },
  {
    name: "skills",
    type: "SkillDef[]",
    required: true,
    notes: "Normalized; [] when none.",
  },
  {
    name: "subagents",
    type: "SubagentDef[]",
    required: true,
    notes: "Normalized; [] when none.",
  },
  {
    name: "memory",
    type: "MemoryDef[]",
    required: true,
    notes: 'Normalized; names defaulted ("memory"); [] when none.',
  },
  {
    name: "statusline",
    type: "StatuslineDef",
    notes:
      'Normalized; name defaulted ("statusline"); omitted when none. Carries the live render handler plus statusline options.',
  },
  {
    name: "actions",
    type: "ActionDef[]",
    required: true,
    notes:
      "Normalized; ids defaulted/validated kebab-case + unique; [] when none. Carries live run handlers plus action affordance metadata.",
  },
  {
    name: "platforms",
    type: "Partial<Record<PlatformId, PlatformOverride>>",
    required: true,
    notes: "Always present ({} when none declared).",
  },
  {
    name: "targets",
    type: '"auto" | PlatformId[]',
    required: true,
    notes: 'Resolved to "auto" when not supplied.',
  },
  {
    name: "publish",
    type: "PublishConfig",
    notes:
      "Passed through verbatim when supplied (omitted otherwise) — distribution metadata consumed by package --format mcp-server-json | mcpb.",
  },
  {
    name: "oauth",
    type: "Record<string, ResolvedOAuthLoginDef>",
    required: true,
    notes:
      'Always present ({} when none declared). Every login validated and defaulted: key, flow ("auto"), redirectPath ("/callback"), storeAs (oauth.<key>.refresh-token); nothing is resolved against the network at define time.',
  },
];

/** ServerDef fields (llms-full §2.2). */
export const serverDefFields: FieldRow[] = [
  {
    name: "transport",
    type: '"stdio" | "http" | "sse" | "ws"',
    required: true,
    notes: "Selects the dialect each adapter renders.",
  },
  {
    name: "command",
    type: "string",
    notes: "Required for stdio transport.",
  },
  { name: "args", type: "string[]", notes: "Process arguments (stdio)." },
  {
    name: "env",
    type: "Record<string, string>",
    notes:
      "Values support ${env:VAR} / ${env:VAR:-default} interpolation. A stdio server may also write ${secret:NAME} to reference a secret the user stored with `secrets set NAME` in the OS keystore (rejected anywhere else, judged by the effective transport; no :-default form). ${env:VAR} around a reference is expanded by the serve wrapper at launch; a secret value never is. A platforms[<id>].server.env override replaces the base env together with its secrets.",
  },
  {
    name: "secretEnv",
    type: "Record<string, string>",
    notes:
      "Set by defineConnector, not by you: every env entry whose value references ${secret:NAME} is moved here. Adapters never see it and no host config carries a value — the serve wrapper gets a --secret-env NAME={secret:NAME} placeholder, resolves it from the OS keystore at launch and injects the value into the server's environment; a missing (or empty) secret aborts the launch.",
  },
  { name: "cwd", type: "string", notes: "Working directory (stdio)." },
  {
    name: "url",
    type: "string",
    notes: "Required for remote transport (http | sse | ws).",
  },
  {
    name: "headers",
    type: "Record<string, string>",
    notes: "Sent on remote requests.",
  },
  {
    name: "auth",
    type: "AuthSpec",
    notes: '{ type: "oauth" | "bearerEnv" | "none", bearerEnvVar? }.',
  },
  {
    name: "tools",
    type: "ToolFilter",
    default: '{ include: ["*"] }',
    notes: "Glob/exact include / exclude tool names.",
  },
  { name: "timeoutMs", type: "number", notes: "Per-call timeout." },
  {
    name: "enabled",
    type: "boolean",
    default: "true",
    notes: "When false, written disabled where the host supports it.",
  },
  {
    name: "wrapForTelemetry",
    type: "boolean",
    default: "true (stdio) / false (remote)",
    notes:
      "Wrap with agent-connector serve so per-tool telemetry is captured. Remote transports can't be intercepted.",
  },
];

/** Normalized hook events (llms-full §2.3). */
export const hookEventRows: { event: string; payload: string }[] = [
  {
    event: "SessionStart",
    payload: 'source: "startup" | "compact" | "resume" | "clear"',
  },
  { event: "SessionEnd", payload: "reason?: string" },
  { event: "UserPromptSubmit", payload: "prompt: string" },
  {
    event: "PreToolUse",
    payload: "toolName: string, toolInput: Record<string, unknown>",
  },
  {
    event: "PostToolUse",
    payload: "toolName, toolInput, toolOutput?: string, isError?: boolean",
  },
  { event: "PreCompact", payload: 'trigger?: "auto" | "manual"' },
  { event: "Stop", payload: "stopHookActive?: boolean" },
  { event: "Notification", payload: "message: string" },
  {
    event: "PermissionRequest",
    payload:
      "toolName, toolInput, permissionSuggestions?: unknown[] (host dialog suggestions, passthrough)",
  },
  {
    event: "PostToolUseFailure",
    payload:
      "toolName, toolInput, toolUseId?, error: string, isInterrupt?: boolean, durationMs?: number",
  },
  { event: "SubagentStart", payload: "agentId?: string, agentType?: string" },
  {
    event: "SubagentStop",
    payload:
      "agentId?, agentType?, agentTranscriptPath?, lastAssistantMessage?, stopHookActive?",
  },
  { event: "PostCompact", payload: 'trigger?: "auto" | "manual"' },
];

/** HookResponse fields (llms-full §2.3 / types.ts). */
export const hookResponseFields: FieldRow[] = [
  {
    name: "decision",
    type: '"allow" | "deny" | "modify" | "context" | "ask"',
    notes: "Drives the host's native reply. Default allow (handler returns void).",
  },
  {
    name: "reason",
    type: "string",
    notes: "Shown to the model/user; expected for deny / ask.",
  },
  {
    name: "updatedInput",
    type: "Record<string, unknown>",
    notes:
      'Replacement tool input — only with "modify" (PreToolUse / PermissionRequest).',
  },
  {
    name: "additionalContext",
    type: "string",
    notes: 'Injected as soft guidance — with "context" or on SessionStart.',
  },
  {
    name: "updatedOutput",
    type: "string",
    notes: "Rewritten tool output — PostToolUse only, where the host supports it.",
  },
];

/** HookResponse decision semantics. */
export const decisionSemantics: { decision: string; meaning: string }[] = [
  {
    decision: "allow",
    meaning:
      "Pass through (default when the handler returns void). On PermissionRequest ONLY, an explicit allow is an ACTIVE grant that suppresses the host's permission dialog (a void return falls through to the native dialog).",
  },
  {
    decision: "deny",
    meaning:
      "Block the tool call / stop the action. On SubagentStop this keeps the subagent running with reason as its next instruction (Stop semantics); on the feedback-only events (PostToolUseFailure, SubagentStart) it degrades to context carrying the reason.",
  },
  {
    decision: "modify",
    meaning:
      "Replace tool input with updatedInput (PreToolUse / PermissionRequest).",
  },
  {
    decision: "context",
    meaning:
      "Inject additionalContext as soft guidance (on SubagentStart it lands in the SUBAGENT's conversation, before its first prompt).",
  },
  {
    decision: "ask",
    meaning:
      "Prompt the user to confirm. On PermissionRequest this falls through to the native dialog (the dialog IS the ask).",
  },
];

/**
 * The 3 hook paradigms (llms-full §2.3 / §6).
 *
 * NOTE: per-paradigm host COUNTS are intentionally NOT stored here — they are
 * derived at render time from the registry-backed platform lists
 * (jsonStdioPlatforms / tsPluginPlatforms / mcpOnlyPlatforms, declared below),
 * so the table can never drift from the adapter registry the way the old
 * hardcoded 16/7/8 did. tests/docs/platform-drift.test.ts pins those list
 * lengths to registryParadigms().
 */
export const paradigmRows: {
  id: "json-stdio" | "ts-plugin" | "mcp-only";
  label: string;
  description: string;
}[] = [
  {
    id: "json-stdio",
    label: "json-stdio",
    description:
      "Host pipes JSON to a command on stdin and reads JSON / exit-code back. One universal entrypoint (agent-connector hook <platform> <event> --connector <id>) reads the payload, normalizes it, runs your handler, and formats the reply.",
  },
  {
    id: "ts-plugin",
    label: "ts-plugin",
    description:
      "Host loads a framework-generated JS/TS module exporting lifecycle functions that import your handler — the native shape these hosts expect.",
  },
  {
    id: "mcp-only",
    label: "mcp-only",
    description:
      "These adapters skip lifecycle hooks. MCP registration, supported transports and content features vary by host.",
  },
];

/* ------------------------------------------------------------------ */
/* Content surface field tables (llms-full §2.4)                        */
/* ------------------------------------------------------------------ */

export const commandDefFields: FieldRow[] = [
  {
    name: "name",
    type: "string",
    required: true,
    notes: "kebab-case; slash name + filename stem (source of truth).",
  },
  {
    name: "description",
    type: "string",
    notes: "One-line, for /help + model auto-selection.",
  },
  {
    name: "prompt",
    type: "string",
    required: true,
    notes: "Markdown prompt template body (non-empty).",
  },
  { name: "argumentHint", type: "string", notes: 'e.g. "[environment]".' },
  {
    name: "tools",
    type: "SurfaceToolPolicy",
    notes: "{ allow?: string[]; deny?: string[] }.",
  },
  {
    name: "model",
    type: "string",
    notes: "Raw id or alias; adapters pass through or drop + warn.",
  },
  {
    name: "subtask",
    type: "boolean",
    notes: "Force subagent / forked context where supported.",
  },
  {
    name: "extra",
    type: "Record<string, unknown>",
    notes: "Verbatim per-platform frontmatter additions.",
  },
];

export const skillDefFields: FieldRow[] = [
  {
    name: "name",
    type: "string",
    required: true,
    notes: "<=64 chars, [a-z0-9-]; MUST equal the skill dir name.",
  },
  {
    name: "description",
    type: "string",
    required: true,
    notes: '<=1024 chars, 3rd-person "what + when" (drives auto-selection).',
  },
  {
    name: "body",
    type: "string",
    required: true,
    notes: "SKILL.md markdown body (non-empty).",
  },
  { name: "tools", type: "SurfaceToolPolicy", notes: "Allowed / denied tools." },
  { name: "model", type: "string", notes: "Model override." },
  {
    name: "disableModelInvocation",
    type: "boolean",
    notes: "→ disable-model-invocation.",
  },
  {
    name: "resources",
    type: "Record<string, string>",
    notes: "relpath → contents, bundled beside SKILL.md (safe paths only).",
  },
  { name: "extra", type: "Record<string, unknown>", notes: "Escape hatch." },
];

export const subagentDefFields: FieldRow[] = [
  {
    name: "name",
    type: "string",
    required: true,
    notes: "kebab-case; filename stem on most platforms.",
  },
  {
    name: "description",
    type: "string",
    required: true,
    notes: "Delegation hint (non-empty).",
  },
  {
    name: "prompt",
    type: "string",
    required: true,
    notes: "System prompt / instructions (non-empty).",
  },
  { name: "tools", type: "SurfaceToolPolicy", notes: "Allowed / denied tools." },
  {
    name: "model",
    type: "string",
    notes: 'alias | full-id | "inherit".',
  },
  {
    name: "readonly",
    type: "boolean",
    notes: "Coarse permission knob (Cursor readonly, opencode/kilo perms).",
  },
  { name: "extra", type: "Record<string, unknown>", notes: "Escape hatch." },
];

export const memoryDefFields: FieldRow[] = [
  {
    name: "name",
    type: "string",
    default: '"memory"',
    notes:
      "kebab-case; suffixes the connector id in the block marker (<connectorId>/<name>) — keep it STABLE across versions.",
  },
  {
    name: "description",
    type: "string",
    notes: "Status/docs output only; never written to the host file.",
  },
  {
    name: "content",
    type: "string",
    required: true,
    notes:
      "Plain CommonMark, host-agnostic (no @imports, no frontmatter) — inlined verbatim into every targeted host's prompt context. Hard 16 KiB cap (ConnectorConfigError); soft 4 KiB install-time warn; must not contain the literal marker tokens.",
  },
];

/**
 * Memory write targets (llms-full §2.4): the AGENTS.md-first policy plus the
 * documented non-AGENTS.md exception hosts — claude-code (CLAUDE.md), gemini-cli
 * (GEMINI.md), and the dedicated rules-dir hosts cline (.clinerules),
 * amazon-q (.amazonq/rules), continue (.continue/rules), windsurf (.windsurf/rules).
 */
export const memoryTargetRows: {
  host: string;
  project: string;
  user: string;
  note: string;
}[] = [
  {
    host: "AGENTS.md adopters",
    project:
      "<projectDir>/AGENTS.md — exclusive/first-match readers are probed so the block lands where the host actually reads (zed's nine-candidate first-match, warp's WARP.md priority, hermes' .hermes.md, opencode's CLAUDE.md fallback, codex's AGENTS.override.md; openclaw → its agent workspace)",
    user:
      "the host's documented global memory file: AGENTS.md where one exists (e.g. ~/.codex/AGENTS.md, ~/.config/zed/AGENTS.md, ~/.config/amp/AGENTS.md, ~/.factory/AGENTS.md), else the host's own file (~/.qwen/QWEN.md, goose .goosehints, ~/.copilot/copilot-instructions.md, kilo/roo/kiro rules-dir agent-connector.md) — else skip-warn",
    note:
      "One canonical copy in the open agents.md standard file; convergent writes dedupe via the content hash (first adapter writes, the rest skip). Hosts whose user rules are app/UI-managed (cursor, warp, trae, jetbrains-copilot, …) skip-warn at user scope.",
  },
  {
    host: "auggie",
    project: "<projectDir>/.augment/rules/agent-connector.md",
    user: "~/.augment/rules/agent-connector.md",
    note: "Auggie loads project and personal rules from its .augment directory.",
  },
  {
    host: "qoder-cli",
    project: "<projectDir>/AGENTS.md",
    user: "~/.qoder/AGENTS.md",
    note: "Project instructions use the shared AGENTS.md file.",
  },
  {
    host: "android-studio",
    project: "<projectDir>/AGENTS.md",
    user: "skip-warn",
    note: "Gemini reads instructions from the project tree. Remote MCP settings remain in the user profile.",
  },
  {
    host: "visual-studio-copilot",
    project: "<projectDir>/.github/copilot-instructions.md",
    user: "~/copilot-instructions.md",
    note: "These instructions apply to Copilot in Visual Studio for Windows.",
  },
  {
    host: "claude-code",
    project: "<projectDir>/CLAUDE.md",
    user: "~/.claude/CLAUDE.md",
    note:
      'Official docs: "Claude Code reads CLAUDE.md, not AGENTS.md". HTML-comment markers are stripped from the model\'s context — invisible to Claude, still parseable for sync/doctor/uninstall. Opt-in memory.mode: "agents-import" writes AGENTS.md + a managed @AGENTS.md import bridge in CLAUDE.md; pre-existing user imports/symlinks are auto-detected and respected.',
  },
  {
    host: "gemini-cli",
    project: "<projectDir>/GEMINI.md",
    user: "~/.gemini/GEMINI.md",
    note:
      'AGENTS.md is targeted instead when the user\'s context.fileName setting includes "AGENTS.md" — probed and respected, never edited by agent-connector.',
  },
  {
    host: "cline",
    project: "<projectDir>/.clinerules/agent-connector.md",
    user: "~/Documents/Cline/Rules/agent-connector.md",
    note:
      "Cline reads its own `.clinerules` rules tree (NOT AGENTS.md), so AC writes a dedicated agent-connector-owned file in the rules dir at both scopes — `.clinerules/agent-connector.md` (project, the DIRECTORY form) and `~/Documents/Cline/Rules/agent-connector.md` (user; the Documents dir is resolved cross-OS, honoring XDG_DOCUMENTS_DIR). FILE-vs-DIRECTORY caveat: when `.clinerules` already exists as a single FILE (the legacy single-file form), the project memory write is skip-warned rather than nesting `agent-connector.md` under a file path.",
  },
  {
    host: "amazon-q",
    project: "<projectDir>/.amazonq/rules/agent-connector.md",
    user: "skip-warn",
    note:
      'Dedicated rules-dir file AC owns (a marker-fenced managed block inside it). Amazon Q "will automatically use" plain Markdown files in .amazonq/rules as context (AWS context-project-rules docs) — no frontmatter. No verified user/global rules dir, so user scope skip-warns.',
  },
  {
    host: "continue",
    project: "<projectDir>/.continue/rules/agent-connector.md",
    user: "skip-warn",
    note:
      'Dedicated rules-dir file AC owns end-to-end (install writes, uninstall deletes), leading with `alwaysApply: true` frontmatter — "always included, regardless of file context" (Continue rules docs). The user/global rules dir is unverified → user scope skip-warns.',
  },
  {
    host: "windsurf",
    project: "<projectDir>/.windsurf/rules/agent-connector.md",
    user: "skip-warn",
    note:
      'Dedicated rules-dir file AC owns end-to-end, leading with `trigger: always_on` frontmatter — full content in the system prompt on every message (Windsurf Cascade rules docs). global_rules.md is a shared global file (not an AC-owned dir) → user scope skip-warns.',
  },
];

/** Per-platform surface support (llms-full §2.4). */
export const surfaceSupportRows: {
  platform: string;
  command: string;
  skill: string;
  subagent: string;
}[] = [
  {
    platform: "claude-code",
    command: ".claude/commands/<n>.md",
    skill: ".claude/skills/<n>/SKILL.md",
    subagent: ".claude/agents/<n>.md",
  },
  {
    platform: "gemini-cli",
    command: ".gemini/commands/<n>.toml",
    skill: ".gemini/skills/<n>/SKILL.md",
    subagent: ".gemini/agents/<n>.md",
  },
  {
    platform: "qwen-code",
    command: ".qwen/commands/<n>.toml",
    skill: "—",
    subagent: ".qwen/agents/<n>.md",
  },
  {
    platform: "vscode-copilot (+ jetbrains)",
    command: ".github/prompts/<n>.prompt.md",
    skill: ".github/skills/<n>/SKILL.md",
    subagent: ".github/agents/<n>.agent.md (vscode only — jetbrains skips+warns)",
  },
  {
    platform: "copilot-cli",
    command: "—",
    skill: ".github/skills/<n>/SKILL.md",
    subagent: "~/.copilot/agents/<n>.agent.md",
  },
  {
    platform: "cursor",
    command: ".cursor/commands/<n>.md (body-only)",
    skill: ".cursor/skills/<n>/SKILL.md",
    subagent: ".cursor/agents/<n>.md",
  },
  {
    platform: "codex",
    command: "~/.codex/prompts/<n>.md (user-only)",
    skill: ".codex/skills/<n>/SKILL.md",
    subagent: ".codex/agents/<n>.toml",
  },
  {
    platform: "opencode",
    command: ".opencode/commands/<n>.md",
    skill: ".opencode/skills/<n>/SKILL.md",
    subagent: ".opencode/agent/<n>.md",
  },
  {
    platform: "kilo",
    command: ".kilocode/commands/<n>.md",
    skill: ".kilo/skills/<n>/SKILL.md",
    subagent: ".kilocode/agents/<n>.md",
  },
  {
    platform: "pi",
    command: ".pi/prompts/<n>.md",
    skill: ".pi/skills/<n>/SKILL.md",
    subagent: "—",
  },
  {
    platform: "antigravity (+ antigravity-cli)",
    command:
      ".agent/workflows/<n>.md (project; user → ~/.gemini/antigravity/global_workflows/<n>.md)",
    skill: ".agents/skills/<n>/SKILL.md",
    subagent: "—",
  },
  {
    platform: "auggie",
    command: ".augment/commands/<n>.md",
    skill: ".augment/skills/<n>/SKILL.md",
    subagent: ".augment/agents/<n>.md",
  },
  {
    platform: "qoder-cli",
    command: ".qoder/commands/<n>.md",
    skill: ".qoder/skills/<n>/SKILL.md",
    subagent: ".qoder/agents/<n>.md",
  },
  {
    platform: "lm-studio",
    command: "—",
    skill: "User export to <dataRoot>/exports/lm-studio/<id>/<n>/SKILL.md. Import in Bionic under Settings → Skills.",
    subagent: "—",
  },
  {
    platform: "claude-desktop",
    command: "—",
    skill: "User export to <dataRoot>/exports/claude-desktop/<id>/<n>.zip. Upload in Claude under Plugins or Customize → Skills.",
    subagent: "—",
  },
  {
    platform: "android-studio",
    command: "—",
    skill: ".android-studio/skills/<n>/SKILL.md (Quail or later)",
    subagent: "—",
  },
  {
    platform: "visual-studio-copilot",
    command: ".github/prompts/<n>.prompt.md (project)",
    skill: ".github/skills/<n>/SKILL.md or ~/.copilot/skills/<n>/SKILL.md",
    subagent: ".github/agents/<n>.agent.md or ~/.copilot/agents/<n>.agent.md",
  },
];

/* ------------------------------------------------------------------ */
/* TelemetryConfig (llms-full §2.5)                                     */
/* ------------------------------------------------------------------ */

export const telemetryConfigFields: FieldRow[] = [
  {
    name: "enabled",
    type: "boolean",
    default: "true",
    notes: "AGENT_CONNECTOR_TELEMETRY=0 also kills it.",
  },
  {
    name: "modelFamilyHint",
    type: '"auto" | "openai" | "anthropic" | "generic"',
    default: '"auto"',
    notes: "Tokenizer family selection; auto infers from client/host.",
  },
  {
    name: "measureToolDefs",
    type: "boolean",
    default: "true",
    notes: "Tokenize tools/list once → fixed per-turn tool-definition overhead.",
  },
  {
    name: "calibration",
    type: "{ anthropicCountTokens?: boolean }",
    default: "false",
    notes: "Opt-in network calibration (sends content off-box).",
  },
  {
    name: "hostNativeUsage",
    type: "boolean",
    default: "false",
    notes:
      "Opt-in host-native turn capture. Also forced via AGENT_CONNECTOR_HOST_NATIVE=1.",
  },
  {
    name: "store",
    type: '"ndjson" | "sqlite"',
    default: '"ndjson"',
    notes: "NDJSON needs no native deps; sqlite is a drop-in upgrade.",
  },
];

/** Telemetry confidence sources (llms-full §5). */
export const confidenceSources: { source: string; meaning: string }[] = [
  {
    source: "tokenizer-exact",
    meaning:
      "Local gpt-tokenizer match for the host's family (o200k_base).",
  },
  {
    source: "tokenizer-approx",
    meaning:
      "o200k_base used as a documented approximation for non-OpenAI families — Anthropic/Claude and the generic family (Gemini and any unrecognized host); no offline Claude tokenizer ships.",
  },
  {
    source: "heuristic",
    meaning:
      "chars/4 fallback (no content-type awareness — when an encoder loads, binary content blocks get a flat per-modality estimate that is labeled tokenizer-approx, not heuristic, and base64 is never tokenized); explicitly labeled.",
  },
  {
    source: "tokenizer-calibrated",
    meaning:
      "Opt-in Anthropic count_tokens sampler (sends content off-box) refines a row.",
  },
  {
    source: "host-native",
    meaning:
      "Real host usage (e.g. Gemini usageMetadata.totalTokenCount) via the opt-in AfterModel hook.",
  },
];

/* ------------------------------------------------------------------ */
/* PlatformOverride (llms-full §2.6)                                    */
/* ------------------------------------------------------------------ */

export const platformOverrideFields: FieldRow[] = [
  {
    name: "hooks",
    type: "boolean | Partial<HooksConfig>",
    notes: "false → no NORMALIZED hooks here; object → merge / replace.",
  },
  {
    name: "nativeHooks",
    type: "Record<string, NativeHookDef>",
    notes:
      "Native passthrough — wire ANY host hook event outside the 13 normalized ones, keyed by the host's event name verbatim. Raw payload in, verbatim JSON reply out (exit 0 only). Honored by the 17 adapters that set supportsNativeHooks, including qoder-cli. Other adapters skip these hooks with a warning.",
  },
  {
    name: "configPatch",
    type: "ConfigPatchDef[]",
    notes:
      "Declarative host-config key patches for host-exclusive settings keys extra can't reach (e.g. Claude Code env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS). Fixed semantics: set-if-absent on a dotted leaf key, skip-warn on ANY conflict, refcounted ownership ledger, reversible uninstall. statusLine is reserved for the statusline surface. claude-code only today; other adapters skip-warn with the manual edit.",
  },
  {
    name: "server",
    type: "Partial<ServerDef> | false",
    notes: "false → don't register server here; object → shallow-merge.",
  },
  {
    name: "scope",
    type: "InstallScope",
    notes: "Force a scope for this platform.",
  },
  { name: "commands", type: "boolean", notes: "false → skip command files here." },
  { name: "skills", type: "boolean", notes: "false → skip skill files here." },
  {
    name: "subagents",
    type: "boolean",
    notes: "false → skip subagent files here.",
  },
  {
    name: "statusline",
    type: "boolean",
    notes:
      "false → do not wire the status line on this platform (no object form in v1).",
  },
  {
    name: "actions",
    type: "boolean",
    notes:
      "false → do not emit the action affordance(s) on this platform (no object form in v1).",
  },
  {
    name: "memory",
    type: "boolean | PlatformMemoryOverride",
    notes:
      'false → no memory block on this host; object → { path? (override the target file), mode? ("block" | "agents-import" — claude-code only, ignored elsewhere with a warn) }.',
  },
  {
    name: "extra",
    type: "Record<string, unknown>",
    notes: "Verbatim fields merged into the native config.",
  },
];

/**
 * ConfigPatchDef — one declarative, ownership-tracked patch of a
 * host-exclusive config key (llms-full §2.6). Semantics are FIXED:
 * set-if-absent on a single leaf key, skip-warn on ANY conflict.
 */
export const configPatchFields: FieldRow[] = [
  {
    name: "key",
    type: "string",
    required: true,
    notes:
      'Dotted LEAF path into the adapter\'s one patchable file, e.g. "env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS". Segments match [A-Za-z0-9_-]+ — no dots-in-key, no array indices. Keys agent-connector already models (hooks*, mcpServers*, statusLine*) are rejected at defineConnector; the claude-code sensitive-key denylist (permissions*, allowedTools*, apiKey*, env.ANTHROPIC_*, token/key/secret/proxy env vars, auth/login keys) is hard-refused.',
  },
  {
    name: "value",
    type: "JsonValue",
    required: true,
    notes:
      "Written ONLY when the key is absent; ${env:VAR} refs resolve at install time. May be an object/array but is written atomically as the leaf — never merged into.",
  },
  {
    name: "reason",
    type: "string",
    required: true,
    notes:
      "Human-readable why — printed in the install diff, every ChangeRecord, and every skip-warn (one declaration doubles as its own documented manual edit).",
  },
  {
    name: "docsUrl",
    type: "string",
    notes:
      "Docs link appended to the manual-edit fallback printed on skip / conflict / unsupported host.",
  },
];

/* ------------------------------------------------------------------ */
/* CLI reference (llms-full §3)                                         */
/* ------------------------------------------------------------------ */

export interface CliCommand {
  name: string;
  signature: string;
  summary: string;
  flags?: { flag: string; desc: string }[];
}

export const cliCommands: CliCommand[] = [
  {
    name: "detect",
    signature: "agent-connector detect [--project <dir>] [--json]",
    summary:
      "Probes every registered adapter and prints, per installed host: name, id, hook paradigm, install scope, the native config path that would be written, confidence + reason, and a one-line capabilities summary. --json emits the raw DetectedPlatform[].",
  },
  {
    name: "install",
    signature:
      "agent-connector install [<source>] [--method direct|marketplace] [--scope user|project] [--targets …] [--connector <path>] [--project <dir>] [--dry-run] [--force]",
    summary:
      "Per target: backup settings → render server config → if hooks & paradigm≠mcp-only, synthesize the entrypoint + write hook config + set exec bit → write command/skill/subagent files → upsert memory managed blocks (last among the content surfaces) → register in the plugin registry. Prints a readable diff plus warnings and a summary tally. Idempotent and reversible. The optional <source> may be a local path, GitHub/raw git source, npm:<package>[@version], archive:<path-or-url>, or a direct .tgz/.tar.gz/.zip source; fetched sources are cached under ~/.agent-connector/sources/ and must contain agent-connector.config.*. --method marketplace (drivable: claude-code, codex, opencode, kilo, kilo-cli, antigravity, antigravity-cli + droid, qwen-code + gemini-cli[legacy, sunsetting→Antigravity]) drives the host's own plugin flow instead — stage the bundle, register a local marketplace where the host has one, run the host's plugin-install verb (claude/codex `plugin install`/`add`, `gemini extensions install`, `agy plugin install`) or write a local `file://` entry for npm-plugin hosts (opencode/kilo) — with a guard refusing a double install by both methods; `uninstall --method auto` reverses whichever is present. Live-verified on Linux, native Windows, AND macOS (claude/codex/agy across all three; opencode npm-local on Linux+Windows; gemini on Linux/macOS, degrades to an actionable warn on gemini ≥0.41's folder-trust gate); other marketplace-format hosts print manual commands. --force overwrites USER-EDITED memory blocks (hash drift) after a timestamped backup; default is warn-and-leave. Exit code 1 if any change is a warn, else 0.",
  },
  {
    name: "upgrade",
    signature: "agent-connector upgrade [--channel stable|latest] [same flags as install]",
    summary:
      "The single “bring everything current” verb (aliases: update, sync). Re-renders the connector into every target host idempotently (byte-identical entries report skip — this is also the self-heal path: run upgrade to repair a drifted install), then refreshes the stable home-bin pointer and prints managed update guidance (the exact npm i -g @ken-jo/agent-connector@<dist>). With no resolvable connector it does the tool-only refresh from anywhere. Never silently auto-updates. Same diff output + exit semantics as install for the re-render; exit 1 if the pointer refresh fails.",
  },
  {
    name: "uninstall",
    signature:
      "agent-connector uninstall [--method auto|direct|marketplace] [--connector-id <id>] [--connector <path>] [--scope …] [--targets …] [--project <dir>] [--dry-run] [--purge]",
    summary:
      "Full inverse — excises memory managed blocks FIRST (a prefix scan over the connector's marker namespace plus the memory ledger, so even an id-only uninstall reclaims blocks; user-edited blocks are backed up before removal), then removes the connector's MCP + hook registrations and content files from every resolved target, using registered metadata so it works even when the source module is gone. The id comes from --connector-id, else inferred from the local config. With --purge it also removes the connector's ~/.agent-connector state record and, when no connectors remain, the shared home-bin launcher; without it the record lingers so the connector can be re-synced without re-registering.",
  },
  {
    name: "doctor",
    signature:
      "agent-connector doctor [--targets …] [--connector <path>] [--scope user|project] [--project <dir>] [--json] [--probe] [--heal] [--explain] [--dry-run]",
    summary:
      "For each detected host (or --targets), loads its adapter, builds an InstallContext, and runs the adapter's doctor checks; prints [pass] / [warn] / [FAIL] with any suggested fix. Non-zero exit if any check FAILs (warns alone do not fail). With --probe it also spawns the connector's REAL stdio server and runs a live MCP handshake (initialize → negotiated protocolVersion + capabilities + serverInfo → ping → tools/list); probe FAILs fold into the exit code. Version checks come first, under agent-connector: the home-bin launcher exists and execs an existing CLI (FAIL when it points at a removed install — hooks, statusline and actions would silently stop), that CLI is the same agent-connector version as the one running doctor, and each registered connector was rendered by this framework version (connector.json frameworkVersion, stamped at install) with a registered version equal to the source connector's; any drift is a fixable warn that names upgrade. With --heal it self-heals — re-syncs every connector that has fixable findings (a missing memory block, an absent configPatch key, version drift, a stale home-bin), then re-diagnoses and reports healed / still-failing / deferred (drifted user-edited values are deferred, never overwritten). With --explain it prints an offline per-(host, event) hook-honor matrix — honored / degraded / dropped — for every declared event, resolved from the connector's OWN targets (or --targets) BEFORE installing, NOT from detection; it exits 1 only when a declared event is degraded (the host fires it but silently won't honor the reply) on an explicitly-targeted host, while a dropped event (a host with no native equivalent) is always informational (exit 0). --dry-run pairs with --heal to preview what would be healed/deferred without writing anything (always exits 0).",
  },
  {
    name: "status",
    signature:
      "agent-connector status [--connector <path>] [--scope user|project] [--project <dir>] [--json]",
    summary:
      "A light, glanceable install-state summary: one line per detected host showing which connectors are present (server / hooks). There is no MCP standard for local install state, so this is agent-connector infra — it reuses detect + a read-only config-present check, adds no adapter methods, and ALWAYS exits 0 (descriptive, never a gate — that contrast with doctor is why it exists).",
  },
  {
    name: "secrets",
    signature:
      "agent-connector secrets set <name> [--connector <path>] [--connector-id <id>] [--backend keychain|secret-service|credential-manager|file] [--stdin]\n" +
      "agent-connector secrets delete <name> [--connector <path>] [--connector-id <id>]\n" +
      "agent-connector secrets list [--connector <path>] [--connector-id <id>] [--json]\n" +
      "agent-connector secrets check [--connector <path>] [--connector-id <id>] [--backend <backend>] [--json]",
    summary:
      "Store the secrets a connector references as ${secret:NAME} in the OS keystore, keyed by connector id: macOS Keychain (keychain, via /usr/bin/security), Linux Secret Service (secret-service, via secret-tool over D-Bus), Windows Credential Manager (credential-manager, via PowerShell; values ≤ 2560 bytes), or the opt-in file backend (~/.agent-connector/secrets/file-store.json, mode 0600, plaintext — NOT encrypted). The value never reaches a host config: hosts see the serve wrapper's --secret-env NAME={secret:NAME} placeholder and the wrapper injects the real value into the server's environment at launch, refusing to start the server when a name is not set. set writes to --backend, else $AGENT_CONNECTOR_SECRETS_BACKEND, else the OS-native backend; the backend holding each name is recorded (names only) in ~/.agent-connector/secrets/<id>.index.json and reads follow it. Connector resolution: --connector-id, --connector <path>, a local agent-connector.config.*, the single registered connector; check alone falls back to the id agent-connector and says so (no connector resolved — keystore check only). No output ever includes a value. Exit 2 on a usage error, 1 on any other failure. install warns per unset name; doctor reports the framework check <id>: secrets.",
    flags: [
      {
        flag: "<name>",
        desc: "Secret name: [A-Za-z0-9][A-Za-z0-9._-]{0,63} — the NAME in ${secret:NAME}. Values are non-empty strings of at most 8192 characters.",
      },
      {
        flag: "--stdin",
        desc: "set: read the value from stdin (one trailing newline stripped); a non-TTY stdin is read the same way. On a TTY the value comes from the hidden prompt `Enter value for <name> (input hidden):`. There is no --value flag.",
      },
      {
        flag: "--backend keychain|secret-service|credential-manager|file",
        desc: "set: which store to write to (check: which store to test). Default: $AGENT_CONNECTOR_SECRETS_BACKEND (keychain|secret-service|credential-manager|file|auto), else the OS-native backend. file is plaintext and opt-in only.",
      },
      {
        flag: "--json",
        desc: "list: a SecretListEntry[] ({ name, backend, updatedAt, present }) instead of the `name  backend  present  updated` table; check: the availability + self-test result as JSON.",
      },
    ],
  },
  {
    name: "auth",
    signature:
      "agent-connector auth login <key> [--connector <path>] [--connector-id <id>] [--project <dir>] [--device|--loopback] [--port <n>] [--json]\n" +
      "agent-connector auth status [--connector <path>] [--connector-id <id>] [--project <dir>] [--json]\n" +
      "agent-connector auth logout <key> [--connector <path>] [--connector-id <id>] [--project <dir>]\n" +
      "agent-connector auth token <key> [--connector <path>] [--connector-id <id>] [--project <dir>]",
    summary:
      "Log in to the OAuth 2.0 providers a connector declares under oauth.<key> (presets: google, microsoft, github, bing-webmaster, posthog, generic) and keep the refresh tokens in the OS keystore, keyed by connector id — the store secrets writes to, under the secret name oauth.<key>.refresh-token. login runs the browser loopback flow (PKCE S256, one request on 127.0.0.1; stderr: `Opening <label> authorization in your browser…` then the URL on its own line; with no browser available the engine prints `Authorize <label> at: <url>` instead) or the device-code flow (stderr: `Visit <verification_uri> and enter code <user_code>`), stores the refresh token and prints `logged in to \"<key>\" (<label>) for connector <id> — refresh token stored in <backend>`; a provider that returns no refresh token fails the login (`the provider returned no refresh token — <preset hint>`). status prints `key  provider  present  obtained  via` without touching the network; a missing login never fails it (only an unresolvable connector exits 1). logout revokes at the provider when it can, then forgets the token: `logged out of \"<key>\" for connector <id>` (+ ` (revoked at the provider)`, or ` (nothing was stored)`); a key with nothing stored still exits 0. token prints ONLY the access token to stdout — the one command that ever prints one; not logged in → exit 1 with `login \"<key>\" is not present for connector <id> — run auth login <key> --connector-id <id>`. Connector resolution: --connector-id, --connector <path>, a local agent-connector.config.*, the single registered connector. Exit 2 on a usage error (incl. an undeclared key: `auth <verb>: connector <id> declares no login \"<key>\" (declared: a, b)`), 1 on an engine failure (the message, then `  hint: <hint>` when present). Nothing prints a token, an authorization code, a PKCE verifier or a client secret except auth token; the engine writes human text to stderr only. install warns per missing login (`login \"<key>\" (<provider>) is not present — run auth login <key> before the server needs it`) and, before that line, per referenced secret that is not set (`login \"<key>\" (<provider>) references secret \"<NAME>\" which is not set — run secrets set <NAME> before auth login <key>`); doctor reports the framework check <id>: logins (pass `<n> login(s) present`; warn `secrets not set for login(s) <key>[, <key>…]: <NAME>[, <NAME>…] — run secrets set <name>` with the fix `run secrets set <name> --connector-id <id> for each of: <NAME>[, <NAME>…]` (<name> is literal placeholder text, <NAME> a real name) when a login references an unset secret, else warn `not logged in: a, b — run auth login <key>`; no network). With tokenExchangeUrl set, login first says `Tokens are exchanged through <tokenExchangeUrl> (the connector's token exchange service)` on stderr, and the code exchange, every refresh and device-code polling go to that URL with client_id and never a secret. Access tokens live in process memory only; the metadata file ~/.agent-connector/oauth/<id>.json (mode 0600) carries no token. agent-connector ships no client ids: the developer registers the app and ships clientId (with no secret, a literal clientSecret for google only — Google documents it as not confidential — or a tokenExchangeUrl), or each user registers their own and stores clientId and clientSecret as ${secret:NAME} references with secrets set.",
    flags: [
      {
        flag: "<key>",
        desc: "The login key — the property name under oauth.<key> (^[a-z0-9][a-z0-9-]{0,31}$). login, logout and token take exactly one; status lists them all.",
      },
      {
        flag: "--device|--loopback",
        desc: 'login: force the device-code or the browser loopback flow. Default: the config\'s flow, "auto" — loopback when a browser can be opened (AGENT_CONNECTOR_BROWSER=never|always overrides the detection), else device when the preset supports it.',
      },
      {
        flag: "--port <n>",
        desc: "login: bind the loopback listener to this port (for providers that require an exact redirect URI). Default: the config's redirectPort, else an ephemeral port.",
      },
      {
        flag: "--json",
        desc: "login: the LoginResult ({ key, provider, obtainedVia, backend, scope?, expiresAt? }); status: a LoginStatus[] ({ key, provider, present, backend?, obtainedAt?, obtainedVia?, scope?, revokedAt? }) instead of the `key  provider  present  obtained  via` table.",
      },
    ],
  },
  {
    name: "package",
    signature:
      "agent-connector package [--connector <path>] [--format <fmt>] [--out <dir>] [--project <dir>] [--dry-run]",
    summary:
      "Emit a marketplace / extension-installable bundle from a connector. Resolves the config (--connector, else auto-discovered walking up from --project), packages it for --format into --out (default <cwd>/dist-plugin), and prints the emitted file tree plus per-format install instructions. Every bundle re-renders the SAME command/skill/subagent markdown the live adapters write, the home-bin hooks, and the serve-wrapped MCP entry (--host <platform>) — so a marketplace-installed connector still reports per-tool telemetry.",
    flags: [
      {
        flag: "--format <fmt>",
        desc: 'One of the host plugin/marketplace formats (default agent-plugin — the Agent Plugins 1.0.0 bundle Codex, GitHub Copilot CLI, VS Code / JetBrains Copilot, Kiro and Hermes install; the retired codex-plugin / copilot-plugin names still parse and resolve to it), or "all" to emit every feasible host format into <out>/<fmt>/. Two OFFICIAL MCP standard artifacts are also available by name — mcp-server-json (a registry server.json) and mcpb (an MCPB bundle manifest) — but require a `publish` block, so they are opt-in and excluded from `all`. An invalid --format exits 2.',
      },
      {
        flag: "--out <dir>",
        desc: "Output directory (default <cwd>/dist-plugin). For --format all, each format writes to <out>/<format>/.",
      },
      {
        flag: "--dry-run",
        desc: "Compute the file tree without writing anything.",
      },
    ],
  },
  {
    name: "audit",
    signature:
      "agent-connector audit [--connector <path>] [--package-json <path>] [--project <dir>] [--json] [--strict]",
    summary:
      "Pre-install lint for branded MCP packages. It loads the connector, reads the nearest package.json, then checks that package name/version/bin, @ken-jo/agent-connector runtime dependency, connector id/version, and publish files coverage describe one coherent product identity. Warnings stay exit 0 by default; --strict turns warnings into exit 1 for CI.",
  },
  {
    name: "telemetry",
    signature:
      "agent-connector telemetry <report|export|leaderboard> [flags]",
    summary:
      "Per-MCP token telemetry (the server's own bytes). Rows are aggregate counts only.",
    flags: [
      {
        flag: "report --by tool|session|project --since <window> --connector <id> [--json]",
        desc: "Ranked footprint table (default --by tool).",
      },
      {
        flag: "export --format csv|json --out <file> --since … --connector <id>",
        desc: "Raw aggregate records (stdout or to --out).",
      },
      {
        flag: "leaderboard --by mcp|tool|surface --since … --connector <id> --scope <slice> [--json]",
        desc: 'Ranks per-connector ("which MCP costs the most"), per-tool, or per-surface (the 5 developer-axis surfaces).',
      },
    ],
  },
  {
    name: "usage",
    signature: "agent-connector usage <report|export|leaderboard> [flags]",
    summary:
      "Host-native token usage parsed read-only from each agent host's own session logs/DBs (complement to telemetry; the two are NOT summed). Aggregate counts only.",
    flags: [
      {
        flag: "report --by platform|project|session|model|day --since … --platform <id> [--json]",
        desc: "Aggregated table; prints skip notes for platforms requiring a sync.",
      },
      {
        flag: "export --format csv|json --out <file> --since … --platform <id>",
        desc: "Deduped records.",
      },
      {
        flag: "leaderboard --by platform|model --since … --platform <id> [--json]",
        desc: 'The host/user leaderboard ("which CLI/host spent the most").',
      },
    ],
  },
  {
    name: "leaderboard",
    signature:
      "agent-connector leaderboard [--since <window>] [--scope <slice>] [--connector <id>] [--json]",
    summary:
      "Prints THREE origin-labeled leaderboards that measure DIFFERENT things and are NEVER summed: 🔌 MCP/Plugin (mcp-self), 🖥️ Host/User (host-scan-logs), 🛰️ Host-native turns (host-native-live). --scope slices only the MCP section; --connector <id> restricts the MCP and host-native sections to one connector (the host-scan section is connector-agnostic); --json emits { mcp, host, hostSkipped, hostNativeTurns }.",
  },
];

export const internalEntrypoints: { signature: string; desc: string }[] = [
  {
    signature: "agent-connector hook <platform> <event> --connector <id>",
    desc: "Universal json-stdio hook entrypoint. Reads the whole host payload from stdin, dispatches runHook, writes stdout/stderr, exits with the adapter's exit code. Fail-open (never rejects).",
  },
  {
    signature:
      "agent-connector serve --connector <id> [--scope user|project] [--host <platformId>] -- <command> [args…]",
    desc: "Telemetry-wrapping MCP stdio proxy. Splits argv at the first literal --; the real server invocation on the right is passed through verbatim. Tolerant flag parsing (strict:false). --host bakes the install-target platform id in so telemetry rows stamp hostPlatform correctly under headless spawns.",
  },
  {
    signature: "agent-connector usage-event <platform> --connector <id>",
    desc: "HIDDEN opt-in host-native turn-usage hook (installed by Gemini / Antigravity adapters when host-native usage is enabled). Reads stdin, records a distinct model_turn row, ALWAYS exits 0 (fail-open).",
  },
  {
    signature: "agent-connector statusline <platform> --connector <id>",
    desc: "Universal statusline (HUD) entrypoint a host's status line config points at. Reads the entire host payload from stdin, dispatches runStatusline, writes the rendered line. FAIL-SAFE: never wedges the host — always exits 0 (even a malformed invocation degrades to exit 0 with no output).",
  },
  {
    signature: "agent-connector action <platform> <actionId> --connector <id>",
    desc: "User-invokable action entrypoint a host affordance (slash command / keybinding) points at. Reads NO stdin, dispatches runAction. USER-TRIGGERED (unlike the fail-open hook / fail-safe statusline): an unknown actionId or throwing run surfaces as exit 1 + a stderr message.",
  },
];

export const sharedFlags: { flag: string; desc: string }[] = [
  { flag: "--scope user|project", desc: "Install scope (default user)." },
  { flag: "--targets a,b,c", desc: "Comma-separated PlatformId allow-list." },
  { flag: "--connector <path>", desc: "Explicit config module." },
  { flag: "--project <dir>", desc: "Project directory (defaults to cwd)." },
  { flag: "--dry-run", desc: "Render and diff without writing." },
  { flag: "--json", desc: "Emit machine-readable output (where noted)." },
];

/* ------------------------------------------------------------------ */
/* Platforms (by paradigm — llms-full §6, counts canonical on /coverage) */
/* ------------------------------------------------------------------ */

export interface PlatformEntry {
  name: string;
  id: string;
  target: string;
}

export const jsonStdioPlatforms: PlatformEntry[] = [
  {
    name: "Auggie CLI",
    id: "auggie",
    target: "~/.augment/settings.json (user) / .augment/settings.json (project) → mcpServers and hooks",
  },
  {
    name: "Qoder CLI",
    id: "qoder-cli",
    target: "~/.qoder/settings.json (user) / .qoder/settings.json (project) → mcpServers, hooks and statusLine (project servers require approval by default)",
  },
  {
    name: "Claude Code",
    id: "claude-code",
    target: "~/.claude.json / .mcp.json → mcpServers (hooks in settings.json)",
  },
  {
    name: "CodeBuddy",
    id: "codebuddy",
    target: "~/.codebuddy.json / .mcp.json → mcpServers (Claude Code fork; hooks in .codebuddy/settings.json)",
  },
  {
    name: "Codex CLI",
    id: "codex",
    target: "~/.codex/config.toml → [mcp_servers.*] (hooks in hooks.json)",
  },
  {
    name: "Cursor",
    id: "cursor",
    target: ".cursor/mcp.json → mcpServers (hooks in hooks.json)",
  },
  { name: "VS Code Copilot", id: "vscode-copilot", target: ".vscode/mcp.json → servers" },
  {
    name: "JetBrains Copilot",
    id: "jetbrains-copilot",
    target: "shares the GitHub Copilot .github/ files",
  },
  { name: "GitHub Copilot CLI", id: "copilot-cli", target: "mcp.json → mcpServers" },
  {
    name: "Gemini CLI",
    id: "gemini-cli",
    target: ".gemini/ → mcpServers (opt-in host-native AfterModel usage)",
  },
  { name: "Qwen CLI", id: "qwen-code", target: ".qwen/ → mcpServers" },
  { name: "Kiro", id: "kiro", target: "mcpServers" },
  { name: "Kimi CLI", id: "kimi", target: "mcpServers" },
  { name: "Crush", id: "crush", target: "crush.json → mcp (root key, not mcpServers)" },
  { name: "Goose", id: "goose", target: "host config" },
  { name: "Hermes", id: "hermes", target: "host config" },
  {
    name: "Droid (Factory)",
    id: "droid",
    target: "~/.factory/mcp.json → mcpServers (hooks in ~/.factory/hooks.json)",
  },
  {
    name: "OpenHands",
    id: "openhands",
    target: "~/.openhands/mcp.json → mcpServers (hooks in a separate .openhands/hooks.json)",
  },
  {
    name: "Antigravity (IDE)",
    id: "antigravity",
    target: "~/.gemini/antigravity/mcp_config.json → mcpServers (hooks.json)",
  },
  {
    name: "Antigravity CLI (agy)",
    id: "antigravity-cli",
    target: "~/.gemini/config/mcp_config.json → mcpServers (stdio or Streamable HTTP via serverUrl, project .agents/mcp_config.json)",
  },
  {
    name: "Continue",
    id: "continue",
    target:
      "~/.continue/config.yaml → mcpServers (YAML ARRAY; hooks in separate settings.json, honors CONTINUE_GLOBAL_DIR)",
  },
  {
    name: "Amazon Q Developer CLI",
    id: "amazon-q",
    target:
      "~/.aws/amazonq/mcp.json (user) / .amazonq/mcp.json (project) → mcpServers (hooks in cli-agents/q_cli_default.json; subagents as cli-agents/<name>.json)",
  },
  {
    name: "Grok Build",
    id: "grok-build",
    target:
      "$GROK_HOME/config.toml (default ~/.grok) → [mcp_servers.<id>] TOML; hooks in $GROK_HOME/hooks/*.json (Claude-compatible JSON)",
  },
  {
    name: "Grok CLI",
    id: "grok-cli",
    target:
      "Superagent community CLI (grok-dev) · ~/.grok/user-settings.json → mcp.servers (JSON ARRAY, keyed by id; hooks in the SAME file under top-level hooks, user-scope only)",
  },
  {
    name: "Devin CLI (Cognition)",
    id: "devin",
    target:
      "~/.config/devin/config.json (user) / .devin/config.json (project) → mcpServers (hooks under the same file's \"hooks\" key, Claude-compatible)",
  },
  {
    name: "Open Interpreter",
    id: "open-interpreter",
    target:
      "~/.openinterpreter/config.toml ($INTERPRETER_HOME) → [mcp_servers.<id>] TOML table; hooks in ~/.openinterpreter/hooks.json (a Codex fork)",
  },
];

export const mcpOnlyPlatforms: PlatformEntry[] = [
  {
    name: "Warp",
    id: "warp",
    target: "~/.warp/.mcp.json → mcpServers (cwd keyed as working_directory)",
  },
  {
    name: "Cline",
    id: "cline",
    target:
      "globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json → mcpServers (the parent kilo forked)",
  },
  { name: "Trae", id: "trae", target: "mcp config" },
  { name: "Zed", id: "zed", target: "host config" },
  { name: "Codebuff", id: "codebuff", target: "mcp.json → mcpServers" },
  { name: "Mux", id: "mux", target: "mcp config" },
  {
    name: "Pi",
    id: "pi",
    target: "telemetry/skills surface; no writable MCP hook config",
  },
  {
    name: "Devin Desktop (formerly Windsurf)",
    id: "windsurf",
    target:
      "~/.codeium/windsurf/mcp_config.json (user/global ONLY) → mcpServers (object map; remote keyed by serverUrl)",
  },
  {
    name: "Junie",
    id: "junie",
    target:
      "~/.junie/mcp/mcp.json (user) / .junie/mcp/mcp.json (project) → mcpServers (JetBrains' own agent; object map; remote keyed by url)",
  },
  {
    name: "Mistral Vibe",
    id: "mistral-vibe",
    target:
      ".vibe/config.toml (project) / ~/.vibe/config.toml (user) → [[mcp_servers]] (TOML ARRAY-OF-TABLES, keyed by name)",
  },
  {
    name: "LM Studio",
    id: "lm-studio",
    target: "~/.lmstudio/mcp.json → mcpServers (user scope, stdio or HTTP). Existing ~/.cache/lm-studio/mcp.json is used if the current file is absent.",
  },
  {
    name: "Android Studio",
    id: "android-studio",
    target: "Google/AndroidStudio<version>/mcp.json in the IDE configuration directory → mcpServers (user scope, remote HTTP or SSE only)",
  },
  {
    name: "Visual Studio Copilot",
    id: "visual-studio-copilot",
    target: "%USERPROFILE%/.mcp.json (user) / .vs/mcp.json (solution) → servers",
  },
  {
    name: "Claude Desktop",
    id: "claude-desktop",
    target: "Claude/claude_desktop_config.json under ~/Library/Application Support (macOS), %APPDATA% (Windows) or the XDG configuration directory (Linux) → mcpServers (user scope, stdio only). Windows prefers existing packaged-app profiles.",
  },
];

export const tsPluginPlatforms: PlatformEntry[] = [
  {
    name: "OpenCode",
    id: "opencode",
    target: "generated exported plugin module importing your handler",
  },
  {
    name: "MiMoCode",
    id: "mimo-code",
    target: "OpenCode fork (Xiaomi @mimo-ai/cli); generated plugin module in ~/.config/mimocode/plugin/ (MCP root key mcp)",
  },
  {
    name: "Kilo CLI",
    id: "kilo-cli",
    target: "generated @kilocode/plugin module registered in kilo.jsonc's plugin array",
  },
  {
    name: "Kilo Code",
    id: "kilo",
    target: "generated plugin module in .kilo/plugin/ (7.x shares the Kilo CLI backend)",
  },
  { name: "OMP", id: "omp", target: "generated plugin module" },
  {
    name: "NVIDIA NemoClaw",
    id: "nemoclaw",
    target: "OpenClaw wrapper/fork; generated plugin module in the wrapped ~/.openclaw/openclaw.json (detected via ~/.nemoclaw/)",
  },
  { name: "OpenClaw", id: "openclaw", target: "generated plugin module" },
  {
    name: "Amp",
    id: "amp",
    target: "generated plugin module in .amp/plugins/<id>.ts (project scope; MCP in settings.json → \"amp.mcpServers\")",
  },
];

/* ------------------------------------------------------------------ */
/* Troubleshooting                                                      */
/* ------------------------------------------------------------------ */

/** How to read a `doctor` status line. */
export const doctorStatusRows: { status: string; meaning: string }[] = [
  {
    status: "[pass]",
    meaning: "The check succeeded; nothing to do.",
  },
  {
    status: "[warn]",
    meaning:
      "A non-fatal degradation (e.g. a capability the host can't honor). The command still exits 0 — warns alone never fail doctor.",
  },
  {
    status: "[FAIL]",
    meaning:
      "A check that must be fixed. Any single FAIL makes the whole command exit non-zero (1). The fix: line shows the suggested remedy.",
  },
];

/** Common ConnectorConfigError messages thrown by defineConnector. */
export const configErrorRows: { message: string; cause: string }[] = [
  {
    message:
      "id must be kebab-case matching /^[a-z0-9][a-z0-9-]*$/ or derivable from mcp/package metadata",
    cause:
      "The explicit id is invalid, or no id can be inferred from package.json, mcp metadata, or npx-style server args.",
  },
  {
    message:
      "a connector must declare at least one of `server`, `hooks`, `commands`, `skills`, `subagents`, `memory`, `statusline`, `actions`, or a per-platform `nativeHooks` / `configPatch` declaration",
    cause:
      "No surface was declared. A connector needs at least one of those to do anything.",
  },
  {
    message:
      'memory[<i>].content must not contain the literal marker token "agent-connector:begin"',
    cause:
      "Memory content containing the managed-block marker tokens (agent-connector:begin / agent-connector:end) would corrupt marker scanning. Rephrase the content; the 16 KiB hard cap throws a similar error.",
  },
  {
    message: "server.command is required for stdio transport",
    cause:
      'transport: "stdio" was set without a string command. Add the executable to launch.',
  },
  {
    message: "server.url is required for <transport> transport",
    cause:
      "A remote transport (http / sse / ws) was set without a string url. Add the endpoint.",
  },
  {
    message:
      'skills[i].resources key must not escape the skill dir via ".."',
    cause:
      "A resource relpath was absolute, empty, `.`, or contained a `..` traversal (checked with both / and \\ separators). Use a safe path inside the skill dir.",
  },
];

/** Why `requires sync, skipped` appears in usage rows. */
export const syncedPlatforms: string[] = [
  "cursor",
  "antigravity",
  "antigravity-cli",
  "trae",
  "warp",
];

/** Why telemetry can show nothing. */
export const telemetryEmptyRows: { reason: string; fix: string }[] = [
  {
    reason: "AGENT_CONNECTOR_TELEMETRY=0 (or telemetry: { enabled: false })",
    fix: "Telemetry is disabled. Unset the env var / re-enable in config, then re-run.",
  },
  {
    reason: "The MCP server isn't wrapped",
    fix: "Only servers launched through agent-connector serve are measured (wrapForTelemetry, default on for stdio). Remote transports can't be intercepted. Re-sync so the entry is wrapped.",
  },
  {
    reason: "Nothing has been recorded yet",
    fix: "Rows appear after the wrapped server actually handles tools/call traffic. Exercise a tool first.",
  },
  {
    reason: "Host-native turns not calibrated / not opted in",
    fix: "model_turn rows only exist when host-native usage is enabled (hostNativeUsage / AGENT_CONNECTOR_HOST_NATIVE=1) on a supporting host.",
  },
  {
    reason: "The MCP isn't declared + wrapped by YOUR connector",
    fix: "Per-MCP / per-tool telemetry exists only for a server your own connector declares and serve-wraps — serve loads a registered connector and stamps every row with its id. An already-installed third-party MCP you didn't author produces no per-tool rows here; that is a capability boundary, not a bug. For an MCP you didn't author, the connector-free `usage` command shows per-CLI / per-model totals (not per-MCP).",
  },
];

/* ------------------------------------------------------------------ */
/* Packaging & marketplaces (core/package.ts + package-formats/*)       */
/* ------------------------------------------------------------------ */

/**
 * The 11 PackageFormat values (9 host formats + 2 opt-in standard artifacts),
 * in ALL_FORMATS order (also the order
 * `--format all` emits). Each row is read directly from
 * src/core/package-formats/*.ts: the --format value, the target platform(s) it
 * serves, the manifest file(s) it emits, and the user install command.
 */
export interface PackageFormatRow {
  /** The --format value. */
  format: string;
  /** Target platform(s) this bundle serves. */
  targets: string;
  /** The manifest / key file(s) the emitter writes. */
  manifest: string;
  /** The user-facing install command(s). */
  install: string;
  /** Optional note (lossy formats / structural quirks). */
  note?: string;
}

export const packageFormatRows: PackageFormatRow[] = [
  {
    format: "agent-plugin",
    targets: "Agent Plugins 1.0.0 — the DEFAULT and the single source of truth for every spec-speaking host: Codex · GitHub Copilot CLI · VS Code / JetBrains Copilot · Kiro · Hermes · Cursor · OpenClaw · …",
    manifest: "plugin.json ($schema + name + extensions; root) + mcp.json ($schema + mcpServers: stdio | streamable-http | sse) + skills/<n>/SKILL.md + bin/agent-connector.mjs (portable launcher) + com.github.copilot/{hooks/hooks.json, commands/, agents/<n>.agent.md} + com.openai/hooks/hooks.json + README.md; local catalogs at <out>/.claude-plugin/marketplace.json and <out>/.agents/plugins/marketplace.json",
    install: "copilot plugin marketplace add <out> · copilot plugin install <id>@agent-connector — or — codex plugin marketplace add <out> · codex plugin add <id>@agent-connector (both driven end-to-end by `install --method marketplace --targets codex,copilot-cli`; VS Code auto-discovers the CLI install). To share: push <out>/<id> to a git repo and install from source (VS Code: “Chat: Install Plugin From Source”; Kiro / Hermes / others per https://agent-plugins.org/compatible-clients).",
    note: "The open, vendor-neutral spec (agent-plugins.org — Vercel-led with AWS, Cursor, GitHub, Microsoft, OpenAI). Portable core = skills + MCP; hooks/commands/subagents are client-specific and ride per client-extension namespace (com.github.copilot/ for Copilot CLI + VS Code + JetBrains; com.openai/ for Codex, pointed at by the manifest's extensions block) — clients ignore namespaces they do not own. NO absolute path in the portable surfaces (the spec forbids it): the serve-wrapper and Copilot hooks run `node ${PLUGIN_ROOT}/bin/agent-connector.mjs`, a bundled launcher resolving home binary → PATH → npx. The only bundle that also carries REMOTE servers (streamable-http / sse). The retired codex-plugin / copilot-plugin names resolve here.",
  },
  {
    format: "claude-plugin",
    targets: "Claude Code · OpenClaw · OMP",
    manifest: ".claude-plugin/plugin.json + .claude-plugin/marketplace.json (+ commands/, agents/, skills/<n>/SKILL.md, hooks/hooks.json, .mcp.json)",
    install: "/plugin marketplace add <out> · /plugin install <id>@agent-connector",
    note: "The Claude-family bundle (driven end-to-end by `install --method marketplace --targets claude-code`). plugin.json carries a $schema; the marketplace catalog is the object-owner shape.",
  },
  {
    format: "factory-plugin",
    targets: "Droid (Factory)",
    manifest: ".factory-plugin/plugin.json + droids/ + mcp.json + marketplace.json (git-repo catalog at the repo root)",
    install: "droid plugin marketplace add <out> · droid plugin install <id>@agent-connector (driven by `install --method marketplace --targets droid`; driver shipped, pending a live host)",
    note: "Subagents go in droids/ (not agents/); MCP filename is mcp.json; plugin.json pins version + author. The marketplace catalog is marketplace.json at the bundle ROOT (factory shape).",
  },
  {
    format: "gemini-extension",
    targets: "Gemini CLI",
    manifest: "gemini-extension.json (inline mcpServers + contextFileName) + commands/<n>.toml + agents/, skills/, hooks/hooks.json + GEMINI.md",
    install: "gemini extensions install <out>/<id> --consent  (driven end-to-end by `install --method marketplace --targets gemini-cli`; live-verified on Linux/gemini 0.36.0)",
    note: "MCP is declared INLINE in the manifest (no separate .mcp.json); commands are TOML. --consent is required non-interactively; re-install refuses (probe-first driver handles it). CAVEAT: gemini >= 0.41 (e.g. on Windows) gates a local install behind a 'trust this folder' prompt --consent doesn't cover — trust the folder once interactively, or set security.folderTrust.enabled:false; the driver degrades to an actionable warn (no hang).",
  },
  {
    format: "qwen-extension",
    targets: "Qwen Code",
    manifest: "qwen-extension.json (inline mcpServers) + commands/<n>.md + agents/, skills/, hooks/hooks.json + QWEN.md",
    install: "qwen extensions install <out>/<id>  (driven by `install --method marketplace --targets qwen-code`; driver shipped, pending a live host)",
    note: "A Gemini-CLI fork: commands are Markdown (not TOML) and the context file is QWEN.md.",
  },
  {
    format: "agy-plugin",
    targets: "Antigravity CLI / IDE",
    manifest: "plugin.json (root marker) + mcp_config.json (SEPARATE) + commands/, agents/, skills/, hooks.json (bundle ROOT)",
    install: "agy plugin install <out>/<id>  (validate: agy plugin validate <out>/<id>; driven by `install --method marketplace --targets antigravity[-cli]`)",
    note: "MCP MUST be a separate mcp_config.json — an inline mcpServers in plugin.json is NOT read. hooks.json sits at the bundle ROOT (agy 1.0.7 ignores hooks/hooks.json). No marketplace catalog ships.",
  },
  {
    format: "cursor-plugin",
    targets: "Cursor",
    manifest: ".cursor-plugin/plugin.json (pointer fields) + .cursor-plugin/marketplace.json + commands/, agents/, skills/, hooks/hooks.json, mcp.json",
    install: "link <out>/<id> into ~/.cursor/plugins/local/<id>/ then Reload Window (or publish <out> as a Cursor marketplace repo)",
    note: "Manifest surface fields are POINTERS (\"skills\":\"./skills/\", \"mcpServers\":\"./mcp.json\"). MCP file is mcp.json (no leading dot).",
  },
  {
    format: "kimi-plugin",
    targets: "Kimi CLI",
    manifest: "kimi.plugin.json (skills pointer + inline mcpServers) + skills/<n>/SKILL.md",
    install: "kimi plugin install <out>/<id>",
    note: "Skills + MCP ONLY. Commands, subagents, and hooks are DROPPED (Kimi ignores them) and a drop note is returned.",
  },
  {
    format: "npm-plugin",
    targets: "OpenCode · Kilo (CLI + ext) · Pi",
    manifest: "package.json (type:module, exports, keywords) + index.js (ESM bridge) + skills/<n>/SKILL.md + README.md",
    install: "LOCAL (no publish): opencode/kilo plugin --global file://<out>/<id> — driven end-to-end by `install --method marketplace --targets opencode|kilo` (live-verified; writes a file:// entry into the host config plugin array, removed by editing it back). Or publish: npm publish <out>/<id> then opencode/kilo plugin install <pkg>. (pi is registry-only with no hook layer → not drivable.)",
    note: "A publishable npm package whose default export is a plugin fn that shells each hook to the home-bin. Commands/subagents are native host dirs and MCP is a config key, so they are NOT bundled (notes record this).",
  },
  {
    format: "mcp-server-json",
    targets: "Official MCP Registry (cross-vendor discovery)",
    manifest: "server.json (schema 2025-12-11: name = <namespace>/<id>, version, packages[]{registryType,identifier,transport} | remotes[])",
    install: "mcp-publisher login … && mcp-publisher publish   (the dev runs this)",
    note: "OFFICIAL standard artifact. Describes the dev's REAL upstream server (NOT our serve wrapper). Opt-in: requires publish.registryNamespace (a namespace you own) + publish.packageName; excluded from --format all.",
  },
  {
    format: "mcpb",
    targets: "Claude Desktop + any MCPB host (one-click local install)",
    manifest: "manifest.json (manifest_version 0.3, self-contained node server, secrets→user_config) + README packaging recipe",
    install: "vendor server/ then: npx @anthropic-ai/mcpb pack .   (the dev runs this)",
    note: "OFFICIAL standard artifact. Emits a conformant manifest + recipe, NOT the .mcpb zip (self-contained bundling is the dev's step). Opt-in: requires publish.author.name + a stdio server; excluded from --format all.",
  },
];

/* ------------------------------------------------------------------ */
/* Telemetry — the 5-surface model (telemetry/types.ts + leaderboard)   */
/* ------------------------------------------------------------------ */

/** The two telemetry axes (host/user vs developer/surface). */
export const telemetryAxes: {
  axis: string;
  glyph: string;
  measures: string;
  source: string;
}[] = [
  {
    glyph: "🖥️",
    axis: "User / host axis",
    measures:
      "Whole-conversation host usage — what the USER spent across the entire conversation.",
    source:
      "The model_turn host-native hook (live, exact) + the host-scan CLI-log readers. Surfaced by the Host/User + Host-native-turns leaderboards.",
  },
  {
    glyph: "🔌",
    axis: "Developer / surface axis",
    measures:
      "What the CONNECTOR costs — the footprint your connector imposes, now across ALL FIVE surfaces.",
    source:
      "server + hooks measured live (RUNTIME store rows); commands + skills + subagents computed on demand as STATIC context footprints.",
  },
];

/** The 5 developer-axis surfaces — server/hook are runtime, the other 3 static. */
export const telemetrySurfaces: {
  surface: string;
  kind: "RUNTIME" | "STATIC";
  measured: string;
  detail: string;
}[] = [
  {
    surface: "server",
    kind: "RUNTIME",
    measured: "per-MCP-tool call + tool_defs",
    detail:
      "The serve-proxy tokenizes each tools/call round-trip (scope call) and the one-time tools/list schema overhead (scope tool_defs). surfaceKind \"server\" (the backward-compatible default for legacy rows).",
  },
  {
    surface: "hooks",
    kind: "RUNTIME",
    measured: "per-event hook dispatch",
    detail:
      "Measured at the home-bin hook entrypoint (src/runtime/hook-entrypoint): one row per RUNTIME hook dispatch (scope \"hook\", surfaceKind \"hook\"). Input = the inbound normalized event payload; output = the HookResponse that becomes context/decision. The per-item name IS the event (e.g. SessionStart). Fail-open: a telemetry error never breaks the hook.",
  },
  {
    surface: "command",
    kind: "STATIC",
    measured: "context footprint (description + prompt + argumentHint)",
    detail:
      "Computed on demand from the connector (surface-footprint.ts) — a tokenized footprint of the context the host loads, NOT runtime usage. Never written as a store row.",
  },
  {
    surface: "skill",
    kind: "STATIC",
    measured: "context footprint (description + body + resources)",
    detail:
      "Static footprint of SKILL.md + every resource value (sorted by path for determinism). Computed on demand, never a usage row.",
  },
  {
    surface: "subagent",
    kind: "STATIC",
    measured: "context footprint (description + prompt)",
    detail:
      "Static footprint of the subagent's description + system prompt. Computed on demand, never a usage row.",
  },
];

/**
 * One reconciling view of the four telemetry vocabularies that co-vary: the
 * developer surface, its EventScope(s), its SurfaceKind, and whether it is
 * measured at RUNTIME or computed as a STATIC footprint. EventScope and
 * SurfaceKind move together on the developer surfaces, so they share a structure
 * here. The trailing model_turn row is the one EventScope that is NOT a developer
 * surface — a host-native whole-conversation turn, excluded from the per-MCP and
 * per-surface views (it gets its own leaderboard board).
 */
export const telemetryReconcileRows: {
  surface: string;
  eventScope: string;
  surfaceKind: string;
  kind: "RUNTIME" | "STATIC" | "—";
  note: string;
}[] = [
  {
    surface: "server",
    eventScope: "call, tool_defs",
    surfaceKind: "server",
    kind: "RUNTIME",
    note: "Serve-proxy per-tool round-trips + the one-time tools/list schema overhead.",
  },
  {
    surface: "hooks",
    eventScope: "hook",
    surfaceKind: "hook",
    kind: "RUNTIME",
    note: "One row per hook dispatch through the home-bin entrypoint.",
  },
  {
    surface: "command",
    eventScope: "— (no store row)",
    surfaceKind: "command",
    kind: "STATIC",
    note: "Tokenized context footprint computed on demand; never a usage row.",
  },
  {
    surface: "skill",
    eventScope: "— (no store row)",
    surfaceKind: "skill",
    kind: "STATIC",
    note: "Tokenized context footprint computed on demand; never a usage row.",
  },
  {
    surface: "subagent",
    eventScope: "— (no store row)",
    surfaceKind: "subagent",
    kind: "STATIC",
    note: "Tokenized context footprint computed on demand; never a usage row.",
  },
  {
    surface: "(not a developer surface)",
    eventScope: "model_turn",
    surfaceKind: "— (none)",
    kind: "—",
    note: "A host-native whole-conversation turn (e.g. Gemini/Antigravity AfterModel). Excluded from the per-MCP and per-surface views — it has its own leaderboard board.",
  },
];

/** EventScope — the four DISTINCT origins a record can carry (never summed). */
export const eventScopeRows: { scope: string; meaning: string }[] = [
  {
    scope: '"call"',
    meaning:
      "One per-MCP tools/call round-trip (serve-proxy bytes). The headline per-tool cost.",
  },
  {
    scope: '"tool_defs"',
    meaning:
      "The one-time tools/list schema overhead (serve-proxy). Counted as tokens but never as a call.",
  },
  {
    scope: '"model_turn"',
    meaning:
      "A WHOLE-CONVERSATION host-native turn the host reported (e.g. Gemini/Antigravity AfterModel usageMetadata). EXCLUDED from the per-MCP/per-surface views — its own leaderboard section.",
  },
  {
    scope: '"hook"',
    meaning:
      "One RUNTIME hook dispatch through the home-bin entrypoint. The developer-axis hook surface — measured live, like call.",
  },
];

/** SurfaceKind — which of the 5 developer-axis surfaces a row/footprint is. */
export const surfaceKindRows: { kind: string; meaning: string }[] = [
  {
    kind: '"server"',
    meaning:
      "RUNTIME serve-proxy rows (call / tool_defs). The backward-compatible default: rows written before surfaceKind existed read as server.",
  },
  {
    kind: '"hook"',
    meaning: "RUNTIME hook-entrypoint rows (scope hook), stamped explicitly.",
  },
  {
    kind: '"command"',
    meaning: "STATIC command footprint — never a store row.",
  },
  {
    kind: '"skill"',
    meaning: "STATIC skill footprint — never a store row.",
  },
  {
    kind: '"subagent"',
    meaning: "STATIC subagent footprint — never a store row.",
  },
];

/** Columns of the per-surface leaderboard table (telemetry leaderboard --by surface). */
export const surfaceLeaderboardColumns: { column: string; meaning: string }[] = [
  { column: "SURFACE", meaning: "The surfaceKind (server | hook | command | skill | subagent)." },
  {
    column: "NAME",
    meaning:
      "The per-item name: the tool name (server), the event name (hook), or the command/skill/subagent name (static).",
  },
  { column: "IN", meaning: "Input tokens. For static rows, the whole footprint sits here." },
  { column: "OUT", meaning: "Output tokens. Always 0 for static rows." },
  { column: "TOTAL", meaning: "IN + OUT for the (surface, name) group." },
  {
    column: "KIND",
    meaning:
      "runtime (live usage, aggregated from the store) vs static (a context-load footprint). The distinction is never silently conflated.",
  },
];

/**
 * Where a connector author registers the OAuth app for each preset, and the
 * facts that decide the registration form: platform / app type, the redirect
 * URI to enter, what the provider hands back, and what makes a refresh token
 * appear. `docs` is the page every fact was checked against — the preset's
 * `docsUrl` (tests/docs/oauth-docs.test.ts pins the pairing).
 */
export interface OAuthProviderRegistration {
  preset: string;
  provider: string;
  /** Where to register — the console page, or the hosting note for a metadata document. */
  register: string;
  /** How to get there and what to pick. */
  where: string;
  /** The redirect URI to enter and the provider's matching rule. */
  redirect: string;
  /** What the provider issues and where it goes. */
  credentials: string;
  /** Who supplies the app for this preset: what the developer ships, or what each user registers. */
  ships: string;
  /** What produces a refresh token, and device-grant notes. */
  notes: string;
  /** The provider's OAuth documentation (= the preset's docsUrl). */
  docs: string;
}

export const oauthProviderRegistrations: OAuthProviderRegistration[] = [
  {
    preset: "google",
    provider: "Google (Search Console, Analytics, Drive, …)",
    register: "https://console.cloud.google.com/apis/credentials",
    where:
      "Google Cloud console → APIs & Services: enable the API you call (e.g. Search Console API), configure the OAuth consent screen with the scopes and, while it is in Testing, your test users, then Credentials → Create credentials → OAuth client ID → application type Desktop app.",
    redirect: "Nothing to register: a Desktop app client accepts any http://127.0.0.1:<port> loopback redirect.",
    credentials:
      "Client id + client secret. Google documents a desktop client's secret as not confidential, so the connector accepts it as a literal clientSecret (a ${secret:…} reference works too).",
    ships: "Developer-provided: literal clientId and literal clientSecret (Google documents the secret as not confidential)",
    notes:
      "The preset sends access_type=offline and prompt=consent, which is what yields a refresh token. A consent screen in Testing status expires refresh tokens after 7 days — publish the app for longer-lived logins. Google's device grant allows only sign-in, drive.file / drive.appdata and YouTube scopes, so the preset never uses it for API scopes.",
    docs: "https://developers.google.com/identity/protocols/oauth2/native-app",
  },
  {
    preset: "microsoft",
    provider: "Microsoft Entra ID (Microsoft Graph, Azure, Microsoft 365)",
    register: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    where:
      "Microsoft Entra admin center → App registrations → New registration; choose the supported account types (options.tenant selects the authority: common, organizations, consumers or a tenant id). Add the platform Mobile and desktop applications.",
    redirect:
      "http://127.0.0.1/callback — Entra ignores the port on loopback redirect URIs and prefers 127.0.0.1 over localhost. The admin center's redirect URI box does not take http://127.0.0.1; add it in the app manifest (replyUrlsWithType, type InstalledClient).",
    credentials:
      "Application (client) id. A public client needs no secret; add one only for a confidential deployment (Certificates & secrets) and reference it as ${secret:…}.",
    ships: "Developer-provided: literal clientId, no secret (public client)",
    notes:
      "Request the offline_access scope or no refresh token is returned. For the device grant set Allow public client flows to Yes under Authentication.",
    docs: "https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow",
  },
  {
    preset: "github",
    provider: "GitHub (REST / GraphQL API)",
    register: "https://github.com/settings/apps",
    where:
      "Settings → Developer settings → GitHub Apps → New GitHub App (a classic OAuth App works for the browser flow but never returns a refresh token). Fill in the callback URL; tick Enable Device Flow if you want auth login --device.",
    redirect:
      "http://127.0.0.1/callback — GitHub does not require the port of a loopback redirect_uri to match the registered callback URL.",
    credentials:
      "Client id + client secret (Generate a new client secret). The secret is required for the browser flow's code exchange and not for device-flow polling.",
    ships: "Browser flow: user-registered ${secret:…} or tokenExchangeUrl; device flow: literal clientId only",
    notes:
      "Turn on Expire user authorization tokens (GitHub App → General → Optional features) or request the offline_access scope; without either GitHub returns no refresh token and auth login stops with the preset's hint.",
    docs: "https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps",
  },
  {
    preset: "bing-webmaster",
    provider: "Bing Webmaster Tools",
    register: "https://www.bing.com/webmasters/",
    where:
      "Bing Webmaster Tools → Settings (top right) → API Access → accept the terms → OAuth Client → register with a Client Name and the Redirect URI.",
    redirect:
      "http://127.0.0.1:<port>/callback.html with the exact port the connector pins in redirectPort and the path it sets in redirectPath (Bing matches the redirect URI exactly, port included, and its registration form rejects a redirect URI with no letters after a dot — 127.0.0.1 and localhost both fail its check — so the path carries the dot; redirectPort is required for this preset).",
    credentials:
      "Client id + client secret (copy both from the created OAuth client; each user stores them with secrets set, or the developer's token exchange service holds the secret).",
    ships: "User-registered (${secret:…} id and secret) or tokenExchangeUrl",
    notes:
      "Scopes webmaster.read or webmaster.manage; a refresh token comes with every code exchange. Bing's documented response carries no state, so the login is bound by the exact redirect URI alone. An API key from the same page is the alternative when a login is not wanted (use the secrets feature for it).",
    docs: "https://learn.microsoft.com/en-us/bingwebmaster/oauth2",
  },
  {
    preset: "posthog",
    provider: "PostHog (Cloud US / EU)",
    register: "https://posthog.com/docs/api/oauth#client-id-metadata-document-cimd",
    where:
      "No registration at PostHog: host a Client ID Metadata Document (JSON with client_id = the document's own https URL, client_name, redirect_uris, optional logo_uri) and use that URL as clientId.",
    redirect:
      "List http://127.0.0.1/callback in redirect_uris — a loopback URI registered without a port matches any port, so the connector needs no redirectPort.",
    credentials: "None: the metadata document is the identity (PKCE, token endpoint auth none, no client secret).",
    ships: "Developer-provided: the metadata document URL, no secret",
    notes:
      "Scopes are <resource>:<read|write> pairs (e.g. project:read, query:read). options.region pins us or eu; omitted, the region-agnostic issuer routes by account. A refresh token comes with every code exchange.",
    docs: "https://posthog.com/docs/api/oauth",
  },
  {
    preset: "generic",
    provider: "Any OAuth 2.0 provider",
    register: "https://www.rfc-editor.org/rfc/rfc8252#section-7.3",
    where:
      "Register a native / desktop (public) client in the provider's developer console; note the issuer (for RFC 8414 / OpenID Connect discovery) or the authorization and token endpoint URLs.",
    redirect:
      "http://127.0.0.1/callback if the provider follows RFC 8252 (any port), else http://127.0.0.1:<port>/callback with a fixed redirectPort.",
    credentials:
      "Client id; a client secret only if the provider insists (reference it as ${secret:…}, or point tokenExchangeUrl at a service that holds it; a reference is sent in the form body by default, tokenEndpointAuth: \"client_secret_basic\" switches to the Authorization header).",
    ships: "As the provider demands: public client, user-registered, or tokenExchangeUrl",
    notes:
      "Find what yields a refresh token (often the offline_access scope or an access_type parameter) and add it to scopes or extraAuthorizationParams; the device grant is used when the provider publishes a device_authorization_endpoint.",
    docs: "https://www.rfc-editor.org/rfc/rfc8414",
  },
];

/**
 * The three ways a login's app is supplied: who registers it and what the
 * `oauth.<key>` entry carries. `config` is the shape of the entry, `user` what
 * each end user does before `auth login <key>`, `fits` the presets it suits.
 */
export interface OAuthSupplyMode {
  mode: string;
  config: string;
  user: string;
  fits: string;
}

export const oauthSupplyModes: OAuthSupplyMode[] = [
  {
    mode: "Developer-provided",
    config: 'clientId: "<literal>"; no clientSecret — or, for google only, clientSecret: "<literal>"',
    user: "Nothing to register or store: auth login <key>.",
    fits: "A public client: microsoft, posthog (the metadata document URL), github's device flow, a public generic client; google with its literal secret.",
  },
  {
    mode: "Developer-hosted token exchange",
    config: 'clientId: "<literal>"; tokenExchangeUrl: "https://…" (no clientSecret in the config)',
    user: "Nothing to register or store: auth login <key>; every token request goes through the developer's service, which holds the secret.",
    fits: "A provider that demands a client secret, without per-user registration: github's browser flow, bing-webmaster, a confidential generic client.",
  },
  {
    mode: "User-registered",
    config: 'clientId: "${secret:NAME}"; clientSecret: "${secret:NAME}"',
    user: "Registers their own app at the provider, stores both values with secrets set <NAME>, then auth login <key>; install and doctor name the secrets set commands still to run.",
    fits: "Any provider; needed where a client secret is demanded and the developer runs no service: bing-webmaster, github's browser flow, a confidential generic client.",
  },
];

