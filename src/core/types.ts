/**
 * core/types — the shared contract surface for agent-connector.
 *
 * Everything in this file is type-only (no runtime), so it is safe to import
 * from anywhere without creating module cycles. It is the single source of
 * truth that every adapter, the telemetry layer, the CLI, and the public API
 * code against.
 *
 * Grounded in the understand-phase report (docs/research/understand-report.md)
 * and generalized from context-mode's proven 15-platform adapter SPI:
 *   - context-mode hardcoded the served identity ("context-mode"); here the
 *     identity defaults from the package that ships the connector
 *     (package.json name/mcpName/bin/version), with defineConnector() overrides
 *     reserved for legacy configs and explicit multi-instance aliases.
 *   - context-mode's session/memory/FTS domain logic is removed from the SPI.
 *   - MCP server registration is modeled here (root key + format differ per
 *     platform, so adapters must render it — it is NOT "100% portable").
 */

// ─────────────────────────────────────────────────────────────────────────
// Platform identity
// ─────────────────────────────────────────────────────────────────────────

/**
 * Stable identifiers for every host platform agent-connector can target.
 *
 * NOTE on usage-only platforms: `"synthetic"` is a TELEMETRY-ONLY id
 * (Octofriend / synthetic.new). It has a usage reader (usage/readers/synthetic)
 * but DELIBERATELY no deploy adapter and no ADAPTER_REGISTRY entry — Octofriend
 * exposes no writable MCP config to install into. The registry-completeness test
 * (tests/adapters/registry-completeness.test.ts) allowlists it for this reason.
 */
export type PlatformId =
  | "claude-code"
  | "codebuddy"
  | "codex"
  | "cursor"
  | "vscode-copilot"
  | "jetbrains-copilot"
  | "copilot-cli"
  | "gemini-cli"
  | "opencode"
  | "mimo-code"
  | "kilo"
  | "kilo-cli"
  | "warp"
  | "hermes"
  | "nemoclaw"
  | "openclaw"
  | "zed"
  | "antigravity"
  | "antigravity-cli"
  | "kiro"
  | "qwen-code"
  | "kimi"
  | "pi"
  | "omp"
  | "droid"
  | "openhands"
  | "cline"
  | "trae"
  | "amp"
  | "codebuff"
  | "mux"
  | "crush"
  | "goose"
  | "amazon-q"
  | "continue"
  | "windsurf"
  | "grok-build"
  | "grok-cli"
  | "devin"
  | "open-interpreter"
  | "junie"
  | "mistral-vibe"
  | "auggie"
  | "qoder-cli"
  | "lm-studio"
  | "android-studio"
  | "visual-studio-copilot"
  | "claude-desktop"
  | "synthetic"
  | "unknown";

/**
 * Hook I/O paradigm — the deepest cross-platform divergence (report §4).
 * Canonical shipped sets (keep in sync with src/adapters/registry.ts — this
 * comment once drifted and seeded a docs-wide misclassification):
 *   - "json-stdio" (26): host pipes JSON to a command on stdin, reads
 *     JSON/exit-code back — Claude Code, CodeBuddy (Tencent, a Claude Code
 *     fork), Codex, Cursor, VS Code/JetBrains Copilot, Copilot CLI, Gemini CLI,
 *     Qwen, Kiro, Kimi, Crush, Goose, Hermes, Droid (Factory), Antigravity (+
 *     the agy CLI), Continue, Amazon Q, Grok Build, Grok CLI, Devin, Open
 *     Interpreter (a Codex fork), Auggie CLI and Qoder CLI. One universal entrypoint binary handles all of
 *     them.
 *   - "ts-plugin" (8): host loads a JS/TS module exporting lifecycle functions
 *     — OpenCode, MiMoCode (an OpenCode fork), Kilo CLI, Kilo, OMP, OpenClaw,
 *     NemoClaw (an OpenClaw wrapper/fork), Amp (.amp/plugins/*.ts). Framework
 *     generates the module.
 *   - "mcp-only" (14): adapters without hook dispatch. A host can provide
 *     native hooks even when its adapter only registers MCP servers.
 */
export type HookParadigm = "json-stdio" | "ts-plugin" | "mcp-only";

/**
 * Install scope, normalized across platforms and ordered low→high precedence.
 * Each adapter maps these to a concrete config path and knows which it supports.
 */
export type InstallScope = "system" | "user" | "project" | "profile" | "managed";

// ─────────────────────────────────────────────────────────────────────────
// MCP server definition (transport-polymorphic, declared once)
// ─────────────────────────────────────────────────────────────────────────

export type Transport = "stdio" | "http" | "sse" | "ws";

export interface ToolFilter {
  /** Glob/exact tool names to expose. Default: ["*"]. */
  include?: string[];
  /** Glob/exact tool names to hide. */
  exclude?: string[];
}

export interface AuthSpec {
  type: "oauth" | "bearerEnv" | "none";
  /** Env var holding the bearer token when type === "bearerEnv". */
  bearerEnvVar?: string;
}

/**
 * A normalized, transport-polymorphic MCP server descriptor. Declared ONCE by
 * the developer; each adapter renders it into that platform's native dialect
 * (root key, field names, format). Adapters that cannot honor a requested
 * transport downgrade-or-skip and report it — they never throw.
 */
export interface ServerDef {
  transport: Transport;

  // ── stdio transport ──
  command?: string;
  args?: string[];
  /**
   * Env vars passed to the server process. Values support ${env:VAR}
   * interpolation; a value may also reference a stored secret as
   * `${secret:NAME}` (stdio servers only) — defineConnector moves such
   * entries into {@link secretEnv}.
   */
  env?: Record<string, string>;
  /**
   * Env entries whose values reference `${secret:NAME}` — POPULATED BY
   * defineConnector (never written by hand). They are delivered by the
   * `serve` wrapper at launch (`--secret-env NAME={secret:X}` placeholders,
   * resolved from the OS keystore into the real server's environment; any
   * `${env:VAR}` around a reference is expanded there too) and are NEVER
   * written to a host config file. A per-host `env` override replaces this
   * map along with `env`. See core/secrets.ts.
   */
  secretEnv?: Record<string, string>;
  cwd?: string;

  // ── remote (http / sse / ws) transport ──
  url?: string;
  headers?: Record<string, string>;
  auth?: AuthSpec;

  // ── common ──
  tools?: ToolFilter;
  timeoutMs?: number;
  /** Default true. When false, the entry is written disabled where supported. */
  enabled?: boolean;

  /**
   * Wrap the server with `agent-connector serve` so per-tool telemetry is
   * captured transparently. Default: true for stdio servers when telemetry is
   * enabled; false for remote servers (cannot intercept) and when explicitly off.
   */
  wrapForTelemetry?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// Normalized lifecycle events + responses
// ─────────────────────────────────────────────────────────────────────────

/**
 * Canonical, platform-agnostic lifecycle event names.
 *
 * The newer additions (PermissionRequest / PostToolUseFailure / SubagentStart /
 * SubagentStop and the trailing PostCompact) have cross-host analogs; hosts
 * without a native analog mark them unsupported in capabilities and the install
 * reports a skip-warn — an event is never silently dropped. PostCompact is
 * observational only (the post-compaction sibling of PreCompact; cannot
 * block/modify) and is appended LAST to keep the canonical order append-only.
 */
export type HookEventName =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PreCompact"
  | "Stop"
  | "Notification"
  | "PermissionRequest"
  | "PostToolUseFailure"
  | "SubagentStart"
  | "SubagentStop"
  | "PostCompact";

interface BaseEvent {
  /** Which host produced this event (from runtime detection). */
  hostPlatform: PlatformId;
  /** Connector id this event is dispatched to. */
  connectorId: string;
  /** Host session id (adapter-extracted; "" when the host provides none). */
  sessionId: string;
  /** Project directory if the host exposes one. */
  projectDir?: string;
  /** Raw host-specific payload for passthrough/escape-hatch use. */
  raw: unknown;
  /**
   * What the host can honor (the adapter's capability flags). OPTIONAL on the
   * TYPE so adapters' parseEvent (which has no capabilities at parse time) need
   * no change, but the runtime ALWAYS populates it before the handler runs — so
   * a hook handler can rely on evt.capabilities being present at runtime.
   */
  capabilities?: PlatformCapabilities;
  /** Install scope, when recovered from the registered metadata (else undefined). */
  scope?: InstallScope;
  /** Async accessor to this connector's own telemetry usage (see HostCtx.telemetry). */
  telemetry?: TelemetryAccessor;
}

export interface PreToolUseEvent extends BaseEvent {
  toolName: string;
  toolInput: Record<string, unknown>;
}

export interface PostToolUseEvent extends BaseEvent {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolOutput?: string;
  isError?: boolean;
}

export interface SessionStartEvent extends BaseEvent {
  source: "startup" | "compact" | "resume" | "clear";
}

export interface SessionEndEvent extends BaseEvent {
  reason?: string;
}

export interface UserPromptSubmitEvent extends BaseEvent {
  prompt: string;
}

export interface PreCompactEvent extends BaseEvent {
  trigger?: "auto" | "manual";
}

/**
 * PostCompact — the post-compaction sibling of {@link PreCompactEvent}. Fires
 * AFTER the host finishes compacting/summarizing the conversation. Observational
 * only: it cannot block or modify (compaction already happened), exactly like
 * PreCompact's reply contract. The single normalized field is `trigger`
 * (manual|auto); everything else rides on `raw`. Codex is the verified firing
 * host (its hook system ships PreCompact AND PostCompact).
 */
export interface PostCompactEvent extends BaseEvent {
  trigger?: "auto" | "manual";
}

export interface StopEvent extends BaseEvent {
  /** True when the stop hook itself was triggered during a previous stop hook. */
  stopHookActive?: boolean;
}

export interface NotificationEvent extends BaseEvent {
  message: string;
}

/**
 * PermissionRequest — the host is about to show a permission dialog for a tool
 * call (unlike PreToolUse, which fires before EVERY execution regardless of
 * permission status). Decision semantics differ from the other tool events:
 *   - "allow" is an ACTIVE grant that suppresses the dialog (it does NOT
 *     override host-side deny rules); `updatedInput` may replace the input.
 *   - "deny" rejects the request; `reason` is shown to the model.
 *   - "ask" / void / no decision falls through to the host's native dialog.
 * Matchers match the tool name, like PreToolUse.
 */
export interface PermissionRequestEvent extends BaseEvent {
  toolName: string;
  toolInput: Record<string, unknown>;
  /**
   * Permission-update entries the host's dialog would offer (e.g. Claude's
   * addRules/behavior/destination records). Host-specific shapes — passthrough.
   */
  permissionSuggestions?: unknown[];
}

/**
 * PostToolUseFailure — a tool call failed (error thrown or failure result).
 * Feedback-only: the tool already failed, so nothing is blockable here.
 * "context" injects `additionalContext` beside the error; a "deny" degrades to
 * the same context shape carrying the reason. Matchers match the tool name.
 */
export interface PostToolUseFailureEvent extends BaseEvent {
  toolName: string;
  toolInput: Record<string, unknown>;
  /** Host correlation id for the failed tool call, when provided. */
  toolUseId?: string;
  /** The failure/error message the host captured. */
  error: string;
  /** True when a user interruption caused the failure. */
  isInterrupt?: boolean;
  /** Tool execution duration in milliseconds, when the host reports it. */
  durationMs?: number;
}

/**
 * SubagentStart — a subagent was spawned. Observe/context-only: "context"
 * injects `additionalContext` into the SUBAGENT's conversation before its first
 * prompt; there is no decision control. Matchers match the agent type.
 */
export interface SubagentStartEvent extends BaseEvent {
  /** Unique subagent id, when the host provides one. */
  agentId?: string;
  /** Agent type (built-in name or a custom subagent's declared name). */
  agentType?: string;
}

/**
 * SubagentStop — a subagent finished responding. Stop semantics: "deny" keeps
 * the subagent running with `reason` as its next instruction; "context" injects
 * `additionalContext`. Matchers match the agent type. NOTE: `agentId` and
 * `agentType` are optional because some hosts (including Claude Code) do not
 * reliably populate agent_type on stop — never depend on them being present.
 */
export interface SubagentStopEvent extends BaseEvent {
  agentId?: string;
  agentType?: string;
  /** The subagent's OWN transcript path (distinct from the parent session's). */
  agentTranscriptPath?: string;
  /** Text of the subagent's final response, when the host provides it. */
  lastAssistantMessage?: string;
  /** True when the stop hook is already continuing this subagent (loop guard). */
  stopHookActive?: boolean;
}

/** Map of event name → its normalized payload type. */
export interface EventPayloadMap {
  SessionStart: SessionStartEvent;
  SessionEnd: SessionEndEvent;
  UserPromptSubmit: UserPromptSubmitEvent;
  PreToolUse: PreToolUseEvent;
  PostToolUse: PostToolUseEvent;
  PreCompact: PreCompactEvent;
  Stop: StopEvent;
  Notification: NotificationEvent;
  PermissionRequest: PermissionRequestEvent;
  PostToolUseFailure: PostToolUseFailureEvent;
  SubagentStart: SubagentStartEvent;
  SubagentStop: SubagentStopEvent;
  PostCompact: PostCompactEvent;
}

/**
 * Normalized hook response. A handler returns a subset of these; the adapter
 * formats it into the host's native reply (exit codes / JSON / control fields).
 * Adapters drop fields the host cannot honor (e.g. updatedOutput where the host
 * cannot rewrite tool output) and the framework reports the degradation.
 */
export interface HookResponse {
  /**
   *  - "allow":   pass through. On PermissionRequest ONLY, an EXPLICIT "allow"
   *               is an active grant that suppresses the host's permission
   *               dialog (a void/decision-less return falls through to the
   *               native dialog instead — an active grant is never implied).
   *  - "deny":    block tool execution / stop the action. On SubagentStop this
   *               keeps the subagent running (Stop semantics); on feedback-only
   *               events (PostToolUseFailure / SubagentStart) it degrades to
   *               context carrying the reason.
   *  - "modify":  replace tool input (PreToolUse / PermissionRequest) with
   *               `updatedInput`
   *  - "context": inject `additionalContext` as soft guidance
   *  - "ask":     prompt the user to confirm (on PermissionRequest: fall
   *               through to the native dialog — the dialog IS the ask)
   */
  decision?: "allow" | "deny" | "modify" | "context" | "ask";
  /** Shown to the model/user; required in spirit for deny/ask. */
  reason?: string;
  /** Replacement tool input — only meaningful with decision "modify". */
  updatedInput?: Record<string, unknown>;
  /** Extra context to inject — meaningful with "context" or on SessionStart. */
  additionalContext?: string;
  /** Rewritten tool output — only where the host supports it (PostToolUse). */
  updatedOutput?: string;
}

/** A handler bound to one event, optionally filtered by a tool matcher. */
export interface HookDefinition<E extends HookEventName = HookEventName> {
  /**
   * Regex string matched against the tool name (tool events, including
   * PermissionRequest / PostToolUseFailure) or the agent type (SubagentStart /
   * SubagentStop). Empty/omitted matches all. Rendered into each host's native
   * matcher syntax where supported, else evaluated by the universal entrypoint
   * at runtime.
   */
  matcher?: string;
  handler(
    event: EventPayloadMap[E],
  ): HookResponse | void | Promise<HookResponse | void>;
  /**
   * Per-host handler override. When dispatching for host X, `hosts[X].handler`
   * WINS over the top-level `handler`; a host not listed here falls back to the
   * top-level handler. Keys MUST be registered platform ids and each entry's
   * handler MUST be a function (validated at defineConnector). The runtime
   * selection preserves fail-open: a missing/invalid per-host entry simply falls
   * back to the top-level handler — selection never throws.
   *
   * The top-level `handler` is ALWAYS required, even when every host is
   * overridden — it is the mandatory fallback (a `hosts`-only definition is a
   * ConnectorConfigError). A per-host handler SHARES the top-level `matcher`
   * (there is no per-host matcher); the matcher is evaluated before per-host
   * selection, so a non-matching subject suppresses the per-host handler too.
   */
  hosts?: Partial<Record<PlatformId, { handler: HookDefinition<E>["handler"] }>>;
}

/** Developer-declared hooks, keyed by canonical event name. */
export interface HooksConfig {
  SessionStart?: HookDefinition<"SessionStart">;
  SessionEnd?: HookDefinition<"SessionEnd">;
  UserPromptSubmit?: HookDefinition<"UserPromptSubmit">;
  PreToolUse?: HookDefinition<"PreToolUse">;
  PostToolUse?: HookDefinition<"PostToolUse">;
  PreCompact?: HookDefinition<"PreCompact">;
  Stop?: HookDefinition<"Stop">;
  Notification?: HookDefinition<"Notification">;
  PermissionRequest?: HookDefinition<"PermissionRequest">;
  PostToolUseFailure?: HookDefinition<"PostToolUseFailure">;
  SubagentStart?: HookDefinition<"SubagentStart">;
  SubagentStop?: HookDefinition<"SubagentStop">;
  PostCompact?: HookDefinition<"PostCompact">;
}

// ─────────────────────────────────────────────────────────────────────────
// Native (passthrough) hooks — platform-scoped escape hatch
// ─────────────────────────────────────────────────────────────────────────

/**
 * The payload a NATIVE (passthrough) hook handler receives. Unlike the
 * normalized {@link EventPayloadMap} events there is NO field mapping: `raw` is
 * the host's stdin JSON exactly as it arrived, so the handler reads the host's
 * own contract (e.g. Claude's snake_case `task_id` / `teammate_name` fields)
 * with full native fidelity.
 */
/**
 * Native passthrough hook event. NOTE: unlike a normalized {@link BaseEvent},
 * this deliberately does NOT carry the HostCtx trio (capabilities / scope /
 * telemetry) — native hooks are a raw-envelope passthrough, so the handler
 * receives only the verbatim payload below.
 */
export interface NativeHookEvent {
  /** Host-native event name, VERBATIM (e.g. "TaskCreated", "WorktreeRemove"). */
  event: string;
  /** Which host produced this event. */
  hostPlatform: PlatformId;
  /** Host session id when the payload carries one ("" when it provides none). */
  sessionId: string;
  /** Project directory when the host reports one (Claude Code: `cwd`). */
  projectDir?: string;
  /** The host's RAW stdin payload, UNTOUCHED — no normalization whatsoever. */
  raw: unknown;
}

/**
 * One native passthrough hook: a handler bound to a HOST-NATIVE event name that
 * is not part of the normalized {@link HookEventName} union.
 *
 * Contract (deliberately minimal — full native fidelity, zero translation):
 *   - The handler receives the host's RAW stdin payload ({@link NativeHookEvent}.raw).
 *   - Whatever the handler RETURNS is serialized VERBATIM as the stdout JSON
 *     reply with exit 0. There is no {@link HookResponse} mapping — the return
 *     value must already be the host's native reply shape. Examples from Claude
 *     Code's contracts: a TaskCreated/TaskCompleted handler returns
 *     `{continue: false, stopReason: "…"}` to stop the teammate entirely; a
 *     MessageDisplay handler returns
 *     `{hookSpecificOutput: {hookEventName: "MessageDisplay", displayContent}}`
 *     to rewrite the rendered text; an Elicitation handler returns
 *     `{hookSpecificOutput: {hookEventName: "Elicitation", action: "accept", content}}`
 *     to answer an MCP user-input request programmatically. For output-ignored
 *     events (e.g. StopFailure, InstructionsLoaded) the handler is
 *     logging/alerting-only and should return void.
 *   - void/undefined → exit 0 with NO output.
 *   - Fail-open: any throw degrades to exit 0 with no output.
 *
 * LIMITATION (v1): exit-2 blocking semantics are NOT modeled — a native handler
 * always exits 0. JSON-on-exit-0 decision control covers Claude Code's events
 * (e.g. `{continue:false, stopReason}` on TaskCreated/TaskCompleted/TeammateIdle),
 * but contracts that REQUIRE a non-zero exit (e.g. WorktreeCreate fails creation
 * on any non-zero exit and wants the path on stdout — which a returned string
 * cannot express as bare text) may not be fully drivable.
 */
export interface NativeHookDef {
  /**
   * Host-native matcher string, written VERBATIM into the host's hook config
   * entry (e.g. Claude's tool-name / agent-type / trigger matchers). The
   * framework does not evaluate it at runtime — the host filters.
   */
  matcher?: string;
  /** Receives the raw host payload; its return is the verbatim stdout reply. */
  handler(evt: NativeHookEvent): unknown | Promise<unknown>;
}

// ─────────────────────────────────────────────────────────────────────────
// Declarative host-config key patches (configPatch) — platform-scoped
// ─────────────────────────────────────────────────────────────────────────

/** A JSON-serializable value (what JSON.parse can produce). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [k: string]: JsonValue };

/**
 * One declarative, ownership-tracked patch of a host-exclusive config key
 * (e.g. Claude Code settings.json `statusLine`, or
 * `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`). SEMANTICS ARE FIXED:
 * set-if-absent on a single leaf key, skip-warn on ANY conflict, refcounted
 * ownership (persisted ledger at `<dataRoot>/state/config-patches.json`),
 * reversible uninstall. No overwrite, no delete, no deep merge, no array ops.
 *
 * Connectors name a host + key, NEVER a file path — the adapter owns the
 * key→file mapping ({@link PlatformCapabilities.supportsConfigPatch}; v1:
 * claude-code only, every other adapter reports the standard skip-warn).
 * Same-file sibling structures that belong to the MCP entry dialect (VS Code
 * `inputs`, Zed `context_servers.<id>.settings`) are NOT configPatch targets —
 * they stay in the adapter / `extra`. Keys agent-connector already models
 * (`hooks*`, `mcpServers*`) are rejected at defineConnector; security-relevant
 * keys are refused by the adapter's documented sensitive-key denylist.
 */
export interface ConfigPatchDef {
  /**
   * Dotted LEAF path into the adapter's declared patchable file, e.g.
   * "statusLine" or "env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS".
   * Segments match /^[A-Za-z0-9_-]+$/ (no dots-in-key, no array indices).
   * Intermediate objects are created only when absent; a non-object
   * intermediate → skip-warn. The VALUE may be an object/array but is
   * written atomically as the leaf — never merged into.
   */
  key: string;
  /**
   * Value written when (and only when) the key is absent. `${env:VAR}` refs
   * are resolved at install time via core/interpolate resolveEnvRefsDeep,
   * matching server-entry behavior.
   */
  value: JsonValue;
  /**
   * REQUIRED human-readable why — printed in the install diff, every
   * ChangeRecord, and every skip-warn (so one declaration doubles as its own
   * documented manual-edit fallback on skip/conflict/unsupported hosts).
   */
  reason: string;
  /** Docs link appended to the manual-edit fallback printed on skip/conflict. */
  docsUrl?: string;
}

// ─────────────────────────────────────────────────────────────────────────
// Platform capabilities
// ─────────────────────────────────────────────────────────────────────────

/** How a host exposes a status-line surface. */
export type StatuslineMode = "command-stdin" | "preset";

/** How a host-native action affordance invokes the connector action verb. */
export type ActionInvocationMode =
  | "exec"
  | "exec-file"
  | "manual-hook"
  | "paste"
  | "plugin-command"
  | "task";

/** Where a host surfaces an action affordance to the user. */
export type ActionAffordanceKind =
  | "command-palette"
  | "extension-command"
  | "hook-panel"
  | "slash-command"
  | "task"
  | "workflow";

/** What a given host can actually honor. The single-API layer degrades to it. */
export interface PlatformCapabilities {
  preToolUse: boolean;
  postToolUse: boolean;
  preCompact: boolean;
  sessionStart: boolean;
  sessionEnd: boolean;
  userPromptSubmit: boolean;
  stop: boolean;
  notification: boolean;
  /**
   * Newer per-event flags (OPTIONAL so existing adapter capability literals
   * compile unchanged; read as `?? false`, mirroring the supportsCommands
   * precedent below). A host that leaves a flag unset does not support the
   * event natively — install reports the standard skip-warn for it.
   */
  permissionRequest?: boolean;
  postToolUseFailure?: boolean;
  subagentStart?: boolean;
  subagentStop?: boolean;
  /**
   * PostCompact — observational post-compaction event (the sibling of
   * preCompact). OPTIONAL, read as `?? false`: a host that leaves it unset does
   * not fire PostCompact natively and a declared hook for it warn-skips at
   * install. v1: codex only (its hook system ships both PreCompact and
   * PostCompact).
   */
  postCompact?: boolean;
  /** Can a PreToolUse hook rewrite tool arguments? */
  canModifyArgs: boolean;
  /** Can a PostToolUse hook rewrite tool output? */
  canModifyOutput: boolean;
  /** Can a hook inject context at session start / compaction? */
  canInjectSessionContext: boolean;
  /** MCP transports this host can register. */
  transports: Transport[];
  /** The host UI owns MCP registration, even for supported transports. */
  manualMcpRegistration?: boolean;
  /** Optional SDK binding for trusted local extensions, never inferred from MCP. */
  privateInputDriver?: "pi" | "omp" | "vscode" | "amp";
  /** Optional editor-side receiver for public prompts when a host omits MCP forms. */
  interactionReceiver?: "vscode" | "jetbrains";
  /** Bundled public dialog binding. MCP form support is negotiated per connection. */
  interactionDriver?: "omp" | "pi" | "amp" | "opencode" | "vscode";
  /**
   * Does this host config support NATIVE ${env:VAR}-style interpolation for the
   * server's secret-bearing fields (command/args/env/url/headers), so the
   * adapter passes the `${env:VAR}` token THROUGH (via rewriteEnvRefs) instead
   * of baking a literal at install time? OPTIONAL, read as `?? false`
   * (supportsNativeHooks precedent). Hosts that leave it unset resolve env-refs
   * to LITERALS (resolveEnvRefsDeep, e.g. Codex TOML), so an unset/defaultless
   * ref would bake `""` — the installer emits a `warn` ChangeRecord for that
   * case (never silent). Set true ONLY on the native-interpolation hosts
   * (claude-code/cursor/vscode-copilot/amp/codebuff): there the token survives
   * into the host config, so the warn would be a false positive.
   */
  nativeServerEnvInterpolation?: boolean;
  /**
   * Native (passthrough) hooks support — can this adapter install
   * {@link PlatformOverride.nativeHooks} entries verbatim into the host's hook
   * config? OPTIONAL, read as `?? false` (supportsCommands precedent). Only
   * claude-code opts in today; an adapter that leaves this unset and receives a
   * nativeHooks declaration gets the standard skip-warn ChangeRecord from the
   * installer (never silent).
   */
  supportsNativeHooks?: boolean;
  /**
   * Declarative host-config key patches — can this adapter apply
   * {@link PlatformOverride.configPatch} entries (set-if-absent, ownership-
   * tracked) to its declared patchable config file? OPTIONAL, read as
   * `?? false` (supportsNativeHooks precedent). v1: claude-code only; an
   * adapter that leaves this unset and receives a configPatch declaration gets
   * the standard skip-warn ChangeRecord from the installer (never silent),
   * plus per-patch manual-edit instructions from `reason`/`docsUrl`.
   */
  supportsConfigPatch?: boolean;
  /**
   * Content-surface support (all OPTIONAL so existing adapter capability
   * literals compile unchanged; read as `?? false`). Only surface-supporting
   * adapters set these true. The BaseAdapter install/uninstall defaults
   * handle the "unsupported" skip/warn regardless of the flag.
   */
  supportsCommands?: boolean;
  supportsSkills?: boolean;
  supportsSubagents?: boolean;
  /**
   * Memory-surface support (managed marker blocks in the host's memory/rules
   * file, AGENTS.md-first). OPTIONAL, read as `?? false` (supportsCommands
   * precedent). Supporting adapters inherit BaseAdapter's generic
   * installMemory/uninstallMemory; the write target comes from the
   * per-adapter `memoryTargets()` hook.
   */
  supportsMemory?: boolean;
  /**
   * Statusline-surface support (a HUD/status line wired at the single home
   * binary). OPTIONAL, read as `?? false` (supportsMemory precedent). Only
   * statusline-supporting adapters set this true; the BaseAdapter
   * install/uninstall defaults skip-warn regardless of the flag. Unlike the
   * content surfaces this is a runtime-dispatched
   * handler — the supporting adapter wires the host's status line at
   * `<homeBin> statusline <host> --connector <id>`.
   */
  supportsStatusline?: boolean;
  /**
   * More precise statusline mode. `command-stdin` means the host runs the
   * framework statusline command and pipes JSON on stdin. `preset` is reserved
   * for hosts that only expose a built-in item picker/config and should NOT be
   * treated as supporting {@link StatuslineDef.render}.
   */
  statuslineMode?: StatuslineMode;
  /** Maximum rendered statusline rows the host documents, when known. */
  statuslineMaxLines?: number;
  /** The host can re-run command statuslines on a timer. */
  statuslineSupportsRefreshInterval?: boolean;
  /** The host can render ANSI color/style sequences in statusline output. */
  statuslineSupportsAnsi?: boolean;
  /** The host has a setting to preserve user command colors/styles. */
  statuslineSupportsRespectUserColors?: boolean;
  /** The host has a setting to hide its built-in context indicator. */
  statuslineSupportsHideContextIndicator?: boolean;
  /**
   * Action-surface support — can this adapter EMIT a host affordance (slash
   * command / palette workflow / exec-file) bound to the universal
   * `<homeBin> action <host> <actionId> --connector <id>` verb? OPTIONAL, read
   * as `?? false` (supportsStatusline precedent). The dispatch BACKBONE shipped
   * first; the EMITTERS now ship only on hosts with a verifiable target: droid
   * (executable command file), hermes (quick_commands exec slash command), kiro,
   * omp, openclaw, pi, warp, zed, plus the nemoclaw fork. Hosts whose slash
   * commands are prompt templates that cannot run a shell verb, or whose plugin
   * APIs expose no command registration, leave this unset — every such adapter's
   * BaseAdapter install/uninstall defaults honestly skip-warn.
   */
  supportsActions?: boolean;
  /**
   * Precise semantics for the emitted action affordance. This is intentionally
   * separate from supportsActions because "supported" spans direct exec, task
   * runners, generated plugin commands, and Warp-style paste workflows.
   */
  actionInvocationMode?: ActionInvocationMode;
  /** The host UI surface where generated action affordances appear. */
  actionAffordanceKind?: ActionAffordanceKind;
}

// ─────────────────────────────────────────────────────────────────────────
// Content surfaces (commands / skills / subagents) — declared once, written
// as native content files by each supporting adapter. CONTENT-ONLY: no runtime
// dispatch, no telemetry wrapping, no home-bin pointer — pure file writers.
// ─────────────────────────────────────────────────────────────────────────

/** Tool access expressed once; adapters render to allowed-tools / tools[] / readonly. */
export interface SurfaceToolPolicy {
  allow?: string[]; // allowed-tools (CSV/array per platform)
  deny?: string[]; // disallowedTools / disallowed-tools
}

/** A slash command (= a Skill on 2026 Claude; adapters pick the right surface). */
export interface CommandDef {
  /** kebab-case; becomes the slash name and the filename stem. Source of truth. */
  name: string;
  /** One-line description for /help + model auto-selection. */
  description?: string;
  /** Prompt template body (markdown). The portable core of the command. */
  prompt: string;
  /** Shown in argument completion, e.g. "[environment]". */
  argumentHint?: string;
  tools?: SurfaceToolPolicy;
  /** Model override (raw id or alias; adapters pass through or drop+warn). */
  model?: string;
  /** Force subagent / forked context where the platform supports it. */
  subtask?: boolean;
  /** Verbatim per-platform frontmatter additions (escape hatch). */
  extra?: Record<string, unknown>;
}

/** An Agent Skill (folder + SKILL.md, Agent Skills open standard). */
export interface SkillDef {
  /** <=64 chars, [a-z0-9-]; MUST equal the skill dir name. Source of truth. */
  name: string;
  /** <=1024 chars, 3rd-person "what + when"; drives model auto-selection. Required. */
  description: string;
  /** SKILL.md markdown body (instructions). */
  body: string;
  tools?: SurfaceToolPolicy;
  model?: string;
  disableModelInvocation?: boolean; // → disable-model-invocation
  /** Extra files bundled beside SKILL.md, relative path → contents. */
  resources?: Record<string, string>; // e.g. { "scripts/run.sh": "...", "references/api.md": "..." }
  /** Verbatim per-platform frontmatter additions (escape hatch). */
  extra?: Record<string, unknown>;
}

/** A named subagent (system-prompt + tool/model scoping). */
export interface SubagentDef {
  /** kebab-case identifier. Source of truth (filename stem on most platforms). */
  name: string;
  /** Delegation hint shown to the orchestrator. Required. */
  description: string;
  /** System prompt = the agent's instructions (markdown body / developer_instructions). */
  prompt: string;
  tools?: SurfaceToolPolicy;
  /** Model: alias|full-id|"inherit". Default left to platform. */
  model?: string;
  /** Coarse permission knob → Cursor readonly, opencode/kilo permission map. */
  readonly?: boolean;
  /**
   * Verbatim per-platform subagent manifest additions (escape hatch).
   *
   * Markdown/frontmatter hosts merge these as frontmatter. Hosts whose subagent
   * files are native config/manifests merge them only when that native format is
   * itself an extensible subagent surface.
   */
  extra?: Record<string, unknown>;
}

/**
 * A standing-guidance entry ("memory") — declared ONCE; each supporting adapter
 * writes it as a MANAGED BLOCK (marker-fenced, hash-stamped,
 * uninstall-reversible — see core/managed-block.ts) into the memory/rules file
 * that host actually reads: AGENTS.md wherever the host supports the agents.md
 * standard (29/35 hosts), the host's own file (CLAUDE.md / GEMINI.md)
 * otherwise. CONTENT-ONLY like commands/skills/subagents: no runtime dispatch,
 * no telemetry wrapping — a pure, surgical file edit that never touches bytes
 * outside its own marker pair.
 */
export interface MemoryDef {
  /**
   * kebab-case identifier; default "memory". Suffixes the connector id in the
   * block marker (`<connectorId>/<name>`), so it must stay STABLE across
   * versions — renaming orphans the old block until the next sync's
   * prefix-scan reclaims it. Two entries without distinct names are a
   * ConnectorConfigError (duplicate name).
   */
  name?: string;
  /** One-line "what this guidance is for" — status/docs output only; never written to the host file. */
  description?: string;
  /**
   * The guidance markdown. Plain CommonMark, host-agnostic: no @imports, no
   * frontmatter, no host-specific syntax — it is inlined verbatim into EVERY
   * targeted host's prompt context. Budgets: ConnectorConfigError above
   * 16 KiB; install-time `warn` ChangeRecord above 4 KiB (every host pays
   * this cost on every prompt). MUST NOT contain the literal marker tokens
   * `agent-connector:begin` / `agent-connector:end` (ConnectorConfigError).
   */
  content: string;
}

// ─────────────────────────────────────────────────────────────────────────
// Statusline surface (a HUD/status line) — a HANDLER surface, declared once.
// SINGULAR (one per connector), unlike the memory[] content array: a connector
// renders ONE status line. Unlike commands/skills/subagents/memory (pure file
// writers) this is a runtime-dispatched handler, like a hook — the host execs
// the home binary, which re-imports the connector module and calls render().
// ─────────────────────────────────────────────────────────────────────────

/**
 * Shared context for handler surfaces. v1: {@link StatuslineContext} extends it
 * (render sees host + capabilities). Hook payloads (the normalized
 * {@link EventPayloadMap} events) keep their existing shape for now and adopt
 * HostCtx in a later phase (lower blast radius — they carry `hostPlatform` +
 * `connectorId` + per-event fields already, and changing the runtime hook
 * payload shape is a wider change than this statusline-only unification).
 */
export interface HostCtx {
  /** Which host is running this handler. */
  host: PlatformId;
  /** What this host can actually honor (the adapter's capability flags). */
  capabilities: PlatformCapabilities;
  /**
   * Install scope, when known. OPTIONAL: scope is an install-time property the
   * runtime recovers from the connector's registered metadata
   * (`readRegisteredMeta(connectorId)?.scope`) and stamps onto the ctx, so it is
   * now POPULATED when the meta carries it. It is still undefined for an
   * unregistered / ad-hoc connector (no meta) or one registered before scope was
   * persisted — branch on `host` + `capabilities` when scope may be absent.
   * CAVEAT: the persisted scope is the install's RUN-WIDE DEFAULT scope; it may
   * differ from the EFFECTIVE per-host scope when the connector set a
   * `platforms[host].scope` override (the single registry record is keyed by
   * connector id only, so it cannot hold a per-host scope). Treat it as the
   * default, not a guaranteed per-host truth.
   */
  scope?: InstallScope;
  /** Project directory, when the host reports it. */
  projectDir?: string;
  /** Host session id, when the host reports it. */
  sessionId?: string;
  /**
   * Async accessor to THIS connector's own telemetry usage (token sums + call
   * count). ASYNC (reads the store); resolves empty zeros when
   * AGENT_CONNECTOR_TELEMETRY=0; NEVER throws (returns zeros on any read error).
   * Stamped by the runtime entrypoint, so a handler reads it via
   * `await ctx.telemetry?.()`. Undefined only in contexts that do not build it.
   */
  telemetry?: TelemetryAccessor;
}

/**
 * Normalized context handed to {@link StatuslineDef.render}. Extends the shared
 * {@link HostCtx} (so render sees `host` + `capabilities` + the optional
 * scope/projectDir/sessionId) and adds the statusline-specific fields. Each
 * adapter's `parseStatusInput` maps the host's verbatim status payload into this
 * shape, filling only the fields that host exposes. `raw` is the untouched host
 * payload (the escape hatch for fields not modeled here).
 */
export interface StatuslineContext extends HostCtx {
  /**
   * Connector id this status line is dispatched for (stamped by the runtime,
   * NOT by the adapter). Kept on StatuslineContext rather than HostCtx: it is a
   * runtime-dispatch detail, and HostCtx is meant to describe the HOST, not the
   * connector being dispatched.
   */
  connectorId?: string;
  /** Working directory the host reports for this session. */
  cwd?: string;
  /** Active model, when the host reports it. */
  model?: { id?: string; displayName?: string };
  /** Running cost, when the host reports it. */
  cost?: { totalUsd?: number };
  /** Context-window usage, when the host reports it. */
  context?: { usedTokens?: number; maxTokens?: number; percent?: number };
  /**
   * THIS connector's OWN recorded MCP telemetry usage (token sums + call count),
   * exposed as a synchronous property. The runtime installs it lazily, so the
   * all-time NDJSON scan happens only if render() reads `ctx.usage`. ALL-TIME
   * for the connector (every stored row) — NOT the host context-window (see
   * `context`) and NOT session-scoped. When runtime-provided, first read returns
   * a real summary (zeros when there's no telemetry or it's switched off, never
   * undefined); it is undefined only for a context that does not provide it.
   * render() can still `await ctx.telemetry?.()` to fetch the same summary via
   * the async accessor.
   */
  usage?: TelemetryUsageSummary;
  /** Path to the session transcript, when the host reports one. */
  transcriptPath?: string;
  /** The host's verbatim status payload (escape hatch). */
  raw: unknown;
}

/** Shared statusline options adapters may honor when the host supports them. */
export interface StatuslineOptions {
  /**
   * Re-run the host command every N seconds in addition to host-driven refreshes.
   * Adapters only write this when the host supports it.
   */
  refreshInterval?: number;
  /** Preserve ANSI colors/styles instead of forcing host styling, when supported. */
  respectUserColors?: boolean;
  /** Hide the host's built-in context indicator, when supported. */
  hideContextIndicator?: boolean;
  /**
   * Clamp rendered output to at most N lines before handing it to the host.
   * This is framework-enforced so one declaration behaves consistently.
   */
  maxLines?: number;
}

export type StatuslineRenderer = (ctx: StatuslineContext) => string | Promise<string>;

/** Per-host statusline override: render function and/or host-specific options. */
export interface StatuslineHostOverride {
  render?: StatuslineRenderer;
  options?: StatuslineOptions;
}

/**
 * A connector's status line ("HUD"): a single handler that renders the line
 * text from the normalized {@link StatuslineContext}. The handler lives in the
 * connector module and is re-imported at runtime (like hook handlers), so it
 * must survive defineConnector resolution as a live function.
 *
 * v1 returns a plain string (no Segment[] yet — a future enhancement). Adapters
 * with {@link PlatformCapabilities.supportsStatusline} wire the host's status
 * line at the single home binary (`<homeBin> statusline <host> --connector
 * <id>`); every other adapter reports the standard skip-warn.
 */
export interface StatuslineDef {
  /**
   * kebab-case id; default "statusline". Stable identifier surfaced in
   * status/docs output (the status line is singular, so it is not used as a
   * marker key like memory names — but it stays kebab-case for consistency).
   */
  name?: string;
  /** One-line "what this status line shows" — status/docs output only. */
  description?: string;
  /**
   * Renderer. Receives the normalized context; returns the status line text.
   * Re-imported at runtime via the connector module path (like hook handlers).
   */
  render: StatuslineRenderer;
  /** Host-neutral options. Unsupported options are ignored by adapters. */
  options?: StatuslineOptions;
  /**
   * Per-host render override. When rendering for host X, `hosts[X].render` WINS
   * over the top-level `render`; a host not listed here falls back to the
   * top-level render. Keys MUST be registered platform ids and each entry's
   * render MUST be a function (validated at defineConnector). The runtime
   * selection preserves fail-safe: a missing/invalid per-host entry simply falls
   * back to the top-level render — selection never throws.
   *
   * The top-level `render` is ALWAYS required, even when every host is
   * overridden — it is the mandatory fallback (a `hosts`-only definition is a
   * ConnectorConfigError). A `hosts` entry targeting a host that has no
   * statusline surface is inert (the runtime no-ops it), exactly as the surface
   * itself skip-warns there.
   */
  hosts?: Partial<Record<PlatformId, StatuslineHostOverride>>;
}

// ─────────────────────────────────────────────────────────────────────────
// Action surface (a user-invokable action) — a HANDLER surface, declared once.
// Like the statusline this is a runtime-dispatched handler (the host execs the
// home binary, which re-imports the connector module and calls run()), NOT a
// pure file writer. UNLIKE the statusline it is USER-TRIGGERED: errors are
// SURFACED (exit 1 + stderr), never failed silently. The dispatch backbone
// shipped first; the affordance EMITTERS (binding a host slash command / palette
// workflow / exec-file to the verb) now ship only where a host has a verified
// trigger target: droid, hermes, kiro, omp, openclaw, pi, warp, zed, plus the
// nemoclaw fork. Those adapters set supportsActions and override
// installActions/uninstallActions.
// Hosts with no verifiable emission target leave supportsActions unset
// (BaseAdapter skip-warn).
// ─────────────────────────────────────────────────────────────────────────

/** What an action's run() returns. v1 minimal: an optional user-facing message. */
export interface ActionResult {
  message?: string;
}

export type ActionHandler = (ctx: HostCtx) => ActionResult | void | Promise<ActionResult | void>;

export interface ActionConfirm {
  title?: string;
  message?: string;
}

export type ActionPlacement =
  | ActionAffordanceKind
  | "default"
  | (string & Record<never, never>);

/** Per-host action override: run function and/or host-specific UI metadata. */
export interface ActionHostOverride {
  run?: ActionHandler;
  label?: string;
  description?: string;
  icon?: string;
  placement?: ActionPlacement | ActionPlacement[];
  confirm?: boolean | ActionConfirm;
}

/**
 * A user-invokable action: an id + a run(ctx) handler. Supporting adapters bind
 * it to a host affordance, while every host can invoke the stable dispatch verb
 * manually (`agent-connector action`). run receives the shared {@link HostCtx}
 * (host + capabilities; no stdin — an action takes no host payload, unlike a
 * hook or status line). The handler lives in the connector module and is
 * re-imported at runtime (like hook handlers / statusline.render), so it must
 * survive defineConnector resolution as a live function.
 */
export interface ActionDef {
  /** kebab-case id; unique within the connector. The verb's positional arg. */
  id: string;
  /** Short display label for hosts that show action names. Defaults to description/id. */
  label?: string;
  /** One-line "what this action does" — status/docs output only. */
  description?: string;
  /** Optional icon name/string for hosts that can display one. */
  icon?: string;
  /** Optional preferred placement; adapters ignore unsupported placements. */
  placement?: ActionPlacement | ActionPlacement[];
  /** Optional confirmation metadata for hosts that can prompt before running. */
  confirm?: boolean | ActionConfirm;
  /**
   * The action handler. Receives the normalized {@link HostCtx}; an optional
   * {@link ActionResult} return prints its `message` to the user. Re-imported at
   * runtime via the connector module path (like hook handlers).
   */
  run: ActionHandler;
  /**
   * Per-host run override. When dispatching for host X, `hosts[X].run` WINS over
   * the top-level `run`; a host not listed here falls back to the top-level run.
   * Same shape/semantics as {@link StatuslineDef.hosts}: keys MUST be registered
   * platform ids and each entry's run MUST be a function (validated at
   * defineConnector). The top-level `run` is ALWAYS the mandatory fallback.
   */
  hosts?: Partial<Record<PlatformId, ActionHostOverride>>;
}

/** Per-host memory tuning — the object form of {@link PlatformOverride.memory}. */
export interface PlatformMemoryOverride {
  /**
   * Override the write target file. Absolute, or resolved against the project
   * dir (project scope) / home dir (user scope). Escape hatch for org
   * conventions (e.g. "docs/AGENTS.md") or a host whose config moved.
   */
  path?: string;
  /**
   * claude-code ONLY (ignored elsewhere, with a `warn` ChangeRecord):
   *  - "block" (default): write the managed block directly into CLAUDE.md.
   *    Zero side-effects beyond the block itself.
   *  - "agents-import": write the canonical block into AGENTS.md and manage a
   *    shared `@AGENTS.md` import bridge block in CLAUDE.md — Anthropic's
   *    documented interop. NOTE: Claude then reads the ENTIRE AGENTS.md
   *    (user content included), which is why this is opt-in.
   * Regardless of mode, when CLAUDE.md already imports or symlinks AGENTS.md
   * the adapter auto-behaves as "agents-import" and never writes a duplicate
   * block into CLAUDE.md.
   */
  mode?: "block" | "agents-import";
}

// ─────────────────────────────────────────────────────────────────────────
// Telemetry (config-time options; runtime types live in telemetry/types.ts)
// ─────────────────────────────────────────────────────────────────────────

/**
 * A handler-facing rollup of THIS connector's own recorded telemetry usage —
 * the sum of every stored row for the connector (inputTokens/outputTokens) plus
 * the row count (`calls`). Aggregate counts only; no raw content (mirrors the
 * {@link ToolEventRecord} contract). Exposed via {@link HostCtx.telemetry}.
 */
export interface TelemetryUsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  calls: number;
}

/**
 * Async accessor a handler calls to read its connector's own telemetry usage.
 * ASYNC (it reads the store). Returns empty zeros when AGENT_CONNECTOR_TELEMETRY=0,
 * and NEVER throws (any read error resolves to zeros) — a handler can always
 * `await ctx.telemetry?.()` without a try/catch.
 */
export type TelemetryAccessor = () => Promise<TelemetryUsageSummary>;

export interface TelemetryConfig {
  /** On by default. Global kill switch also via AGENT_CONNECTOR_TELEMETRY=0. */
  enabled?: boolean;
  /** Tokenizer family selection. "auto" infers from client/host. */
  modelFamilyHint?: "auto" | "openai" | "anthropic" | "generic";
  /** Tokenize tools/list schemas once → fixed per-turn tool-definition overhead. */
  measureToolDefs?: boolean;
  /** Opt-in network calibration (sends content off-box — off by default). */
  calibration?: { anthropicCountTokens?: boolean };
  /**
   * OPT-IN host-native turn-usage capture (off by default). When enabled, the
   * Gemini / Antigravity adapters ALSO install an AfterModel / PostInvocation hook
   * that reads the host's `usageMetadata` and records a DISTINCT `model_turn`
   * telemetry row (confidence `host-native`). Whole-conversation, never summed with
   * the per-MCP `call` rows. May also be forced on at install via the env switch
   * AGENT_CONNECTOR_HOST_NATIVE=1. Aggregate counts only; no raw content stored.
   */
  hostNativeUsage?: boolean;
  /** Storage backend. NDJSON (default) needs no native deps; sqlite is an upgrade. */
  store?: "ndjson" | "sqlite";
}

// ─────────────────────────────────────────────────────────────────────────
// Connector config (the public, write-once surface)
// ─────────────────────────────────────────────────────────────────────────

/** Per-platform override / escape hatch (report §3.2). */
export interface PlatformOverride {
  /**
   * false → do not install the NORMALIZED hooks on this platform; object →
   * merge/replace hooks. Does not affect `nativeHooks` below (a sibling,
   * explicitly platform-scoped declaration).
   */
  hooks?: boolean | Partial<HooksConfig>;
  /**
   * NATIVE HOOKS PASSTHROUGH — wire ANY host hook event that is not in the
   * normalized {@link HookEventName} union, keyed by the host's event name
   * VERBATIM. This immediately covers all 30 current Claude Code events (e.g.
   * TaskCreated, TaskCompleted, TeammateIdle, StopFailure, MessageDisplay,
   * WorktreeCreate/WorktreeRemove, Elicitation/ElicitationResult,
   * InstructionsLoaded, ConfigChange, FileChanged, CwdChanged, …) and any
   * future event a host adds — with zero agent-connector releases.
   *
   * Scoping: per-platform-keyed, so a declaration only ever applies to the
   * platform it is declared under. Adapters without
   * {@link PlatformCapabilities.supportsNativeHooks} report a skip-warn
   * ChangeRecord at install (never silent). Declaring one of the 13 normalized
   * event names here is a ConnectorConfigError — use the normalized `hooks`
   * API for those.
   *
   * PROMOTION CRITERIA: an event graduates from nativeHooks to the normalized
   * union when ≥3 hosts ship a native analog (per the living cross-host
   * matrix); TaskCreated/TaskCompleted are the named first candidates.
   */
  nativeHooks?: Record<string, NativeHookDef>;
  /**
   * Declarative host-config key patches (set-if-absent, ownership-tracked,
   * skip-warn on ANY conflict — see {@link ConfigPatchDef} for the full fixed
   * contract). Platform-scoped by construction: a declaration only ever
   * applies to the platform it is declared under, and only adapters with
   * {@link PlatformCapabilities.supportsConfigPatch} (v1: claude-code) apply
   * it; every other adapter reports the standard skip-warn ChangeRecord with
   * the per-patch manual-edit instructions (never silent).
   */
  configPatch?: ConfigPatchDef[];
  /** false → do not register the MCP server here; object → shallow-merge into ServerDef. */
  server?: Partial<ServerDef> | false;
  /** Force a specific scope for this platform. */
  scope?: InstallScope;
  /** false → skip command files on this platform. */
  commands?: boolean;
  /** false → skip skill files on this platform. */
  skills?: boolean;
  /** false → skip subagent files on this platform. */
  subagents?: boolean;
  /**
   * false → do not write memory blocks on this platform;
   * object → per-host target/mode tuning ({@link PlatformMemoryOverride}).
   */
  memory?: boolean | PlatformMemoryOverride;
  /** false → do not wire the status line on this platform (no object form in v1). */
  statusline?: boolean;
  /** false → do not emit the action affordance(s) on this platform (no object form in v1). */
  actions?: boolean;
  /** Verbatim fields merged into the native config (reach platform-exclusive features). */
  extra?: Record<string, unknown>;
}

/**
 * Distribution metadata for the OFFICIAL MCP standard artifacts `package` can
 * emit — the registry `server.json` and the MCPB `.mcpb` bundle. These describe
 * the developer's REAL upstream MCP server (what a registry installer / Claude
 * Desktop runs directly), NOT agent-connector's telemetry `serve` wrapper, so
 * they need inputs the cross-platform install does not: the namespace the dev
 * proved ownership of, their published package name, and bundle author info.
 *
 * All optional — a connector that never publishes to the registry or as a
 * bundle can omit this entirely; the relevant `package --format` raises a clear,
 * actionable error only when its required field is missing.
 */
export interface PublishConfig {
  /**
   * Reverse-DNS namespace the developer OWNS, e.g. "io.github.acme" or
   * "com.acme". server.json `name` is rendered as `${registryNamespace}/${id}`.
   * agent-connector never mints a namespace on the dev's behalf — the registry
   * requires proven ownership (the `mcp-publisher login` step the dev runs).
   */
  registryNamespace?: string;
  /**
   * The developer's REAL published package that runs the MCP server, e.g.
   * "@acme/acme-db-mcp" — server.json packages[].identifier. Required to emit a
   * registry npm package entry (we cannot guess the published name).
   */
  packageName?: string;
  /** Package registry base URL. Default https://registry.npmjs.org for npm. */
  registryBaseUrl?: string;
  /** Bundle author. The MCPB manifest requires author.name. */
  author?: { name: string; email?: string; url?: string };
}

/**
 * MCP package identity read from the developer's package.json or from the
 * wrapped npm package metadata. This is the source of truth for the branded
 * package/bin that users see; the host MCP key/runtime id can be derived from it
 * using common MCP package naming conventions.
 */
export interface McpPackageIdentity {
  /** npm package that ships the branded MCP connector or upstream MCP server. */
  packageName?: string;
  /** MCP registry canonical name, usually package.json `mcpName`. */
  mcpName?: string;
  /** package.json `bin` exposed to users, e.g. "acme-db". */
  bin?: string;
  /**
   * Advanced override for the host MCP config key/runtime id. Omit for the
   * normal package-derived alias; set only for multi-instance installs.
   */
  hostAlias?: string;
}

export interface ResolvedMcpPackageIdentity extends McpPackageIdentity {
  /** The derived host MCP config key/runtime id when one can be inferred. */
  hostAlias?: string;
}

// ─────────────────────────────────────────────────────────────────────────
// OAuth logins (`oauth.<key>`)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Provider preset ids (core/oauth/presets.ts). A preset supplies endpoints,
 * PKCE / device-flow support, the token-endpoint auth method and provider
 * quirks; `generic` takes an `issuer` (RFC 8414 / OIDC discovery) or explicit
 * `authorizationEndpoint` + `tokenEndpoint`.
 */
export type OAuthPresetId = "google" | "microsoft" | "github" | "bing-webmaster" | "posthog" | "generic";

/**
 * How `auth login` obtains the authorization: `loopback` (RFC 8252 §7.3 — a
 * one-request server on 127.0.0.1 receives the redirect), `device` (RFC 8628
 * device authorization grant), or `auto` — loopback when a browser can be
 * opened, else device when the preset supports it.
 */
export type OAuthFlow = "auto" | "loopback" | "device";

/** Client authentication at the token endpoint (RFC 6749 §2.3.1); `none` = public client (client_id only). */
export type OAuthTokenEndpointAuth = "client_secret_post" | "client_secret_basic" | "none";

/**
 * One OAuth 2.0 provider a connector logs in to (`oauth.<key>`). The user
 * authorizes once (`<bin> auth login <key>`); the refresh token is kept in
 * the connector's secret namespace under {@link storeAs}; the server mints
 * access tokens with `getAccessToken({ connectorId, key })`. Who supplies the
 * app: the connector author registers it and ships `clientId` (with no secret,
 * a literal secret for a preset whose provider documents it as not
 * confidential, or a `tokenExchangeUrl` to the author's own service that holds
 * the secret), or each user registers their own app and stores the id and
 * secret in the keystore (`${secret:NAME}` in both fields).
 */
export interface OAuthLoginDef {
  /** Preset id; `generic` needs `issuer` or both `authorizationEndpoint` and `tokenEndpoint`. */
  provider: OAuthPresetId;
  /**
   * The app's client id at the provider: a literal (the author registered the
   * app — the normal case), `${env:VAR}` (expanded from the process environment
   * at login and refresh time; a host-spawned server does not see shell exports),
   * or exactly one `${secret:NAME}` reference when each user registers their own
   * app and stores the id with `secrets set NAME` (the keystore is the per-user
   * value store that install and doctor check; the id is not secret).
   */
  clientId: string;
  /**
   * Exactly one `${secret:NAME}` reference (the user's keystore). A literal is
   * accepted only for a preset whose provider documents an installed app's
   * client secret as not confidential (`google`); it is then persisted with the
   * rest of the login definition. Exclusive with `tokenExchangeUrl`.
   */
  clientSecret?: string;
  /**
   * The developer's token exchange service (https): every request the engine
   * would send to the provider's token endpoint — the authorization-code
   * exchange, refresh, device-code polling — goes here instead, with `client_id`
   * and never a client secret; the service adds the secret and forwards to the
   * provider, returning the provider's response unchanged. Exclusive with
   * `clientSecret`. The device authorization request and revocation still go
   * to the provider, as a public client.
   */
  tokenExchangeUrl?: string;
  /** Provider scope strings, at least one. */
  scopes: string[];
  /** Default "auto": loopback when a browser can be opened, else device when the preset supports it. */
  flow?: OAuthFlow;
  /** Fixed loopback port for providers that need an exact redirect URI match (default: ephemeral). */
  redirectPort?: number;
  /** Default "/callback". */
  redirectPath?: string;
  /** generic: RFC 8414 / OIDC discovery root. Presets may set it; a value here overrides. */
  issuer?: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  deviceAuthorizationEndpoint?: string;
  revocationEndpoint?: string;
  tokenEndpointAuth?: OAuthTokenEndpointAuth;
  /** PKCE S256; presets set the default. */
  pkce?: boolean;
  /** Extra query params on the authorization request (presets add e.g. Google's access_type=offline). */
  extraAuthorizationParams?: Record<string, string>;
  /** Preset-specific options, e.g. posthog `{ region: "eu" }`, microsoft `{ tenant: "common" }`. */
  options?: Record<string, string>;
  /** Secret name holding the refresh token. Default `oauth.<key>.refresh-token`. */
  storeAs?: string;
}

/**
 * An {@link OAuthLoginDef} after defineConnector: the login key stamped and
 * the three defaults applied. Persisted verbatim in the registry record; holds
 * client ids, `${secret:NAME}` references, a `tokenExchangeUrl` and, for a
 * preset whose provider documents the client secret as not confidential, that
 * literal secret — never a keystore value or a token.
 */
export interface ResolvedOAuthLoginDef extends OAuthLoginDef {
  key: string;
  /** Default applied ("auto"). */
  flow: OAuthFlow;
  /** Default applied ("/callback"). */
  redirectPath: string;
  /** Default applied (`oauth.<key>.refresh-token`). */
  storeAs: string;
}

/** What a developer passes to defineConnector(). */
export interface ConnectorConfig {
  /**
   * Optional stable MCP server/install id (kebab-case). Prefer package.json
   * identity (`name`, `mcpName`, `bin`) so agent-connector can derive this from
   * the package that ships the connector. Keep `id` for explicit multi-instance
   * aliases or legacy configs.
   */
  id?: string;
  /** Override package identity when package.json is absent or intentionally different. */
  mcp?: McpPackageIdentity;
  /** Optional host-facing label override; defaults to the derived install id. */
  displayName?: string;
  /**
   * Optional connector version override. Prefer package.json `version` when the
   * connector config ships inside an npm package.
   */
  version?: string;
  /** The MCP server to deploy. Omit for a hooks-only connector. */
  server?: ServerDef;
  /** Lifecycle hooks. Omit for a server-only connector. */
  hooks?: HooksConfig;
  /** Telemetry options. Telemetry is ON by default even if this is omitted. */
  telemetry?: TelemetryConfig;
  /** Slash commands to deploy as native content files. */
  commands?: CommandDef[];
  /** Agent Skills to deploy as native content files. */
  skills?: SkillDef[];
  /** Named subagents to deploy as native content files. */
  subagents?: SubagentDef[];
  /**
   * Standing guidance written as managed marker blocks into each host's
   * memory/rules file (AGENTS.md-first). Omit when the connector ships none.
   */
  memory?: MemoryDef[];
  /**
   * The connector's status line (a HUD). SINGULAR — a connector renders ONE
   * status line. Omit when the connector ships none.
   */
  statusline?: StatuslineDef;
  /**
   * User-invokable actions (each an id + run(ctx) handler the universal
   * `agent-connector action` verb dispatches). Omit when the connector ships
   * none. The host-affordance binding is a later phase; v1 ships the dispatch
   * backbone only.
   */
  actions?: ActionDef[];
  /** Per-platform overrides / escape hatches. */
  platforms?: Partial<Record<PlatformId, PlatformOverride>>;
  /** "auto" (all detected) or an explicit allow-list. Default "auto". */
  targets?: "auto" | PlatformId[];
  /** Distribution metadata for the registry server.json + MCPB bundle formats. */
  publish?: PublishConfig;
  /**
   * OAuth 2.0 providers the connector logs in to, keyed by login key
   * (`^[a-z0-9][a-z0-9-]{0,31}$`). The user runs `auth login <key>` once; the
   * refresh token lives in the OS keystore and the server calls
   * `getAccessToken`. Omit when the connector needs no login.
   */
  oauth?: Record<string, OAuthLoginDef>;
}

/**
 * A validated, normalized connector — what defineConnector() returns and what
 * adapters/CLI consume. All optional config fields are resolved to defaults.
 */
export interface ResolvedConnector {
  id: string;
  mcp?: ResolvedMcpPackageIdentity;
  displayName: string;
  version: string;
  server?: ServerDef;
  hooks: HooksConfig;
  hookEvents: HookEventName[];
  telemetry: Required<Omit<TelemetryConfig, "calibration">> & {
    calibration: { anthropicCountTokens: boolean };
  };
  /** Normalized commands; defaults applied; [] when none. */
  commands: CommandDef[];
  /** Normalized skills; defaults applied; [] when none. */
  skills: SkillDef[];
  /** Normalized subagents; defaults applied; [] when none. */
  subagents: SubagentDef[];
  /** Normalized memory entries; names defaulted ("memory"); [] when none. */
  memory: MemoryDef[];
  /**
   * Normalized status line (a HUD); name defaulted ("statusline"). Undefined
   * when the connector declares none. SINGULAR (not an array) — see
   * {@link StatuslineDef}. Carries the live `render` handler, so it survives
   * defineConnector but NOT JSON serialization (re-imported at runtime, like
   * hook handlers).
   */
  statusline?: StatuslineDef;
  /**
   * Normalized actions (each id defaulted/validated kebab-case + unique); [] when
   * none. Carries the live `run` handlers, so it survives defineConnector but NOT
   * JSON serialization (re-imported at runtime, like hook handlers / the
   * statusline render).
   */
  actions: ActionDef[];
  platforms: Partial<Record<PlatformId, PlatformOverride>>;
  targets: "auto" | PlatformId[];
  /** Distribution metadata (registry server.json + MCPB bundle); passed through verbatim. */
  publish?: PublishConfig;
  /** Normalized logins (key stamped, defaults applied); {} when the connector declares none. */
  oauth: Record<string, ResolvedOAuthLoginDef>;
}

// ─────────────────────────────────────────────────────────────────────────
// Detection / install results / diagnostics
// ─────────────────────────────────────────────────────────────────────────

/** Result of detecting one platform on this machine. */
export interface DetectedPlatform {
  id: PlatformId;
  name: string;
  installed: boolean;
  paradigm: HookParadigm;
  capabilities: PlatformCapabilities;
  /** Native config path that would be written for `scope`. */
  configPath: string;
  scope: InstallScope;
  reason: string;
  confidence: "high" | "medium" | "low";
}

/** Runtime "which host is executing me right now" signal. */
export interface DetectionSignal {
  platform: PlatformId;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export interface ChangeRecord {
  /** Show an instruction for a host that needs an explicit import or removal. */
  manualStep?: boolean;
  platform: PlatformId;
  action: "create" | "update" | "skip" | "remove" | "warn";
  /** File touched (when applicable). */
  path?: string;
  detail: string;
}

export interface InstallResult {
  connectorId: string;
  dryRun: boolean;
  changes: ChangeRecord[];
  warnings: string[];
  /**
   * Render-only digest of the resolved connector (id/version/server/hooks/
   * telemetry/surface counts), threaded in by the CLI command so the friendly
   * renderer can print a connector header. OPTIONAL: the core install/uninstall
   * functions never populate it (they don't shape presentation) — the CLI
   * attaches it from the {@link ResolvedConnector} it already loaded. The
   * `--json` machine contract does NOT include it; see cli/app
   * buildConnectorSummary / renderInstallResult.
   */
  connector?: ConnectorSummary;
}

/**
 * A minimal, presentation-only digest of a {@link ResolvedConnector} used by the
 * CLI's friendly install/uninstall/upgrade output. Lives here (not in cli/) so
 * {@link InstallResult} can reference it without a CLI→core import cycle; it is
 * BUILT by cli/app buildConnectorSummary. Render-only: never part of any machine
 * (JSON) contract.
 */
export interface ConnectorSummary {
  id: string;
  version: string;
  displayName?: string;
  /** stdio command line / remote URL; absent ⇒ hooks-only connector. */
  server?: { transport: string; command: string };
  hookEvents: string[];
  telemetryEnabled: boolean;
  commands: number;
  skills: number;
  subagents: number;
  memory: number;
  hasStatusline: boolean;
  actions: number;
}

export interface DiagnosticResult {
  check: string;
  status: "pass" | "fail" | "warn";
  message: string;
  fix?: string;
  /**
   * true ⇒ a plain re-sync re-asserts this (the surface is simply absent and
   * agent-connector owns it). Omitted/false ⇒ heal must DEFER (drift we'd
   * clobber, external dep, or ambiguous ownership).
   */
  fixable?: boolean;
}

/** Lightweight adapter-defined doctor check (synchronous thunk). */
export interface HealthCheck {
  readonly name: string;
  check(): { status: "OK" | "FAIL"; detail?: string };
}
