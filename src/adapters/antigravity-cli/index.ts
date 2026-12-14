/**
 * adapters/antigravity-cli — Google Antigravity CLI (`agy`) platform adapter.
 *
 * Antigravity ships in two distinct runtimes that share the Gemini-family
 * `~/.gemini` tree and ALL of the same native formats (the JSON `mcp_config.json`
 * shape, the `hooks.json` lifecycle-hook shape, markdown Workflows, and Agent
 * Skills `SKILL.md`): the IDE/desktop app (the parent `AntigravityAdapter`,
 * id "antigravity") and this standalone CLI binary `agy` (id "antigravity-cli").
 *
 * The CLI uses ~/.gemini/config/mcp_config.json even when an older IDE
 * config exists. agy 1.0.5 ignored servers placed only in the IDE directory.
 * agy 1.5.27 exposes offline verification via `agy mcp list`.
 * https://antigravity.google/docs/cli/mcp/
 *
 * Project scope is IDENTICAL to the IDE adapter (`<proj>/.agents/…`), as is every
 * hook/command/skill render and the runtime parse/format — all inherited.
 *
 * The parent resolves hooks.json alongside the MCP config. Workflows and
 * skills keep the inherited IDE path probes.
 *
 * STATUSLINE SURFACE (LIVE-VERIFIED 2026-06-21, agy v1.0.10): the `agy` CLI ships
 * a first-party custom status line — `/statusline <command>` configures a shell
 * command that agy execs on each refresh, piping a JSON status payload on stdin.
 * The config is persisted in the GLOBAL `~/.gemini/antigravity-cli/settings.json`
 * under the top-level `statusLine` key, value shape `{ enabled: true, command }`
 * — NOT claude-code's `{ type:"command", command }` and NOT qwen-code's nested
 * `ui.statusLine`. This was confirmed by a real headless `agy -p` turn with the
 * statusLine command pointed at a stdin-logging script: the captured payload is
 *   { cwd, session_id, conversation_id, transcript_path,
 *     model:{ id, display_name },
 *     workspace:{ current_dir, project_dir },
 *     version,
 *     context_window:{ total_input_tokens, total_output_tokens,
 *                       context_window_size, used_percentage,
 *                       remaining_percentage,
 *                       current_usage:{ input_tokens, output_tokens, … } },
 *     exceeds_200k_tokens, product, quota, agent_state, vcs, sandbox,
 *     plan_tier, email, terminal_width }
 * Only the antigravity-cli FORK wires this (the IDE app's payload is not verified),
 * so the CLI adapter overrides `capabilities` to add `supportsStatusline: true`
 * and the statusline parse/format/install/uninstall here — every other path stays
 * inherited from {@link AntigravityAdapter}.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { AntigravityAdapter, adapter as antigravityIdeAdapter } from "../antigravity/index.js";
import type { Adapter, HookReply, InstallContext } from "../spi.js";
import type {
  ChangeRecord,
  DetectedPlatform,
  HealthCheck,
  HookEventName,
  JsonValue,
  PlatformCapabilities,
  PlatformId,
  StatuslineContext,
} from "../../core/types.js";
import {
  buildHomeBinStatuslineCommand,
  isHomeBinStatuslineCommand,
} from "../../core/spawn.js";
import { ledgerEntriesOwnedBy, loadConfigPatchLedger } from "../../core/config-patch-ledger.js";

const HOST: PlatformId = "antigravity-cli";

/**
 * settings.json key the statusline surface owns on `agy`. The agy CLI stores its
 * custom status line under the TOP-LEVEL `statusLine` key (a single segment —
 * unlike qwen-code's nested `ui.statusLine`). LIVE-VERIFIED against agy v1.0.10
 * (binary StatusLineConfig JSON tags `statusLine`/`command`/`enabled`; a real turn
 * accepted and fired this shape). We own the `statusLine` leaf via the SAME
 * refcounted ownership ledger as configPatch — never clobbering a `statusLine` a
 * user (or another tool) already set.
 */
const STATUSLINE_KEY = "statusLine";

/**
 * The `agy` statusLine custom-command stdin payload (the documented status-line
 * input agy pipes on stdin, read once). Every field optional — a refresh only
 * carries what the host knows. LIVE-CAPTURED (agy v1.0.10, 2026-06-21). Unmodeled
 * fields (version, agent_state, vcs, plan_tier, quota, product, email,
 * terminal_width) stay in StatuslineContext.raw.
 *
 * NOTE the divergence from qwen-code: agy's `context_window.current_usage` is an
 * OBJECT (`{ input_tokens, output_tokens, … }`), NOT a number — so used tokens are
 * derived from the top-level `total_input_tokens + total_output_tokens`, and the
 * percent from `used_percentage`.
 */
interface AgyStatuslineInput {
  cwd?: string;
  session_id?: string;
  conversation_id?: string;
  transcript_path?: string;
  version?: string;
  model?: { id?: string; display_name?: string };
  workspace?: { current_dir?: string; project_dir?: string };
  context_window?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    context_window_size?: number;
    used_percentage?: number;
    remaining_percentage?: number;
    current_usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
}

export class AntigravityCliAdapter extends AntigravityAdapter implements Adapter {
  override readonly id: PlatformId = HOST;
  override readonly name = "Antigravity CLI";

  /**
   * Capabilities = the inherited IDE surface, with CLI-specific
   * divergences applied on top:
   *
   *   - `supportsStatusline: true` — the `agy` custom status line, live-verified
   *     above (the IDE app does NOT advertise statusline; its payload is unverified).
   *   - `sessionStart: false` — the `agy` CLI does NOT recognize a SessionStart
   *     hook. LIVE-VERIFIED (agy): the binary's recognized hook events are exactly
   *     PreToolUse / PostToolUse / PreInvocation / PostInvocation / Stop — the
   *     `/hooks` UI lists only those five and writing both SessionStart + PreToolUse
   *     into hooks.json loads ONLY PreToolUse. Declaring SessionStart on the IDE
   *     `antigravity` adapter is left UNCHANGED (this finding is agy-CLI-specific
   *     and was NOT verified for the IDE app). This flag is the source of truth for
   *     the docs hooks-matrix + the fleet-wide never-silent-drop contract; the
   *     matching install-time warn-skip is driven by {@link supportedHookEvents}.
   *
   * Everything else is spread from the IDE adapter's own capabilities so the two
   * surfaces stay in lock-step (a parent field added later flows in automatically).
   * `super.capabilities` is unusable here: the parent's `capabilities` is an
   * instance FIELD (not on the prototype), so it resolves to undefined in a
   * subclass field initializer — spread the IDE singleton instead.
   */
  override readonly capabilities: PlatformCapabilities = {
    ...antigravityIdeAdapter.capabilities,
    transports: ["stdio", "http"],
    supportsStatusline: true,
    statuslineMode: "command-stdin",
    sessionStart: false,
  };

  /**
   * The hook events the `agy` CLI actually recognizes. LIVE-VERIFIED: agy's hook
   * event tokens are exactly PreToolUse / PostToolUse / PreInvocation /
   * PostInvocation / Stop — confirmed by the `/hooks` UI listing only those five,
   * by the binary's hook-event tokens, and by agy loading ONLY PreToolUse when
   * both SessionStart + PreToolUse are written into hooks.json. SessionStart is
   * therefore DROPPED: a declared SessionStart hook warn-skips at install rather
   * than writing an inert hooks.json entry that never loads / never fires / never
   * shows in `/hooks`. NOTE: PreInvocation / PostInvocation are agy-only events
   * with no canonical AC analog — left unmapped here (a possible future
   * nativeHooks enhancement, NOT this fix). This narrows the IDE's
   * {@link AntigravityAdapter.supportedHookEvents} (which still includes
   * SessionStart for the IDE app, where this finding was not verified).
   */
  private static readonly CLI_SUPPORTED_EVENTS: ReadonlySet<HookEventName> =
    new Set<HookEventName>(["PreToolUse", "PostToolUse", "Stop"]);

  protected override supportedHookEvents(): ReadonlySet<HookEventName> {
    return AntigravityCliAdapter.CLI_SUPPORTED_EVENTS;
  }

  // ── Detection ────────────────────────────────────────────────────────────

  /**
   * Probe the CLI's runtime markers, DISTINCT from the IDE app even though the
   * two share `~/.gemini/antigravity/`: the `agy` binary at ~/.local/bin/agy
   * (the definitive CLI marker, CONFIRMED present) and the shared
   * ~/.gemini/antigravity/ tree (or a user-scope mcp_config candidate / the
   * project config). Reported before the IDE adapter in the registry so the
   * more-specific CLI marker (the `agy` binary) wins host detection. Note: a
   * machine with ONLY the IDE (no `agy` binary) will not match here, while one
   * with the CLI matches on the binary regardless of the shared config dir.
   */
  override detectInstalled(projectDir: string): DetectedPlatform {
    const home = homedir();
    const userConfig = this.resolveUserConfigPath();
    const agyBin = join(home, ".local", "bin", "agy");
    const sharedDir = join(home, ".gemini", "antigravity");
    const projectConfig = join(projectDir, ".agents", "mcp_config.json");

    // The `agy` binary is the definitive CLI marker. The shared antigravity dir
    // and the user-scope mcp_config candidates are secondary signals (they also
    // match a pure-IDE install, so the binary is what truly distinguishes the CLI).
    const cliMarker = existsSync(agyBin);
    const userInstalled =
      cliMarker ||
      existsSync(sharedDir) ||
      this.userConfigCandidates().some((parts) => existsSync(join(home, ...parts)));
    const projInstalled = existsSync(projectConfig);
    const installed = userInstalled || projInstalled;

    // Report the scope/path that actually matched, so a project-only install
    // isn't misreported as a (non-existent) user install.
    const scope = projInstalled && !userInstalled ? "project" : "user";
    const configPath = scope === "project" ? projectConfig : userConfig;

    return {
      id: this.id,
      name: this.name,
      installed,
      paradigm: this.paradigm,
      capabilities: this.capabilities,
      configPath,
      scope,
      reason: installed
        ? scope === "project"
          ? `found project Antigravity CLI config at ${projectConfig}`
          : `found Antigravity CLI (agy) at ${agyBin} / shared ${sharedDir}`
        : `no Antigravity CLI install at ${agyBin}, ${sharedDir}, or ${projectConfig}`,
      // The `agy` binary is a high-confidence CLI marker; matching only the shared
      // config dir is weaker (it could be a pure-IDE install).
      confidence: cliMarker ? "high" : installed ? "medium" : "low",
    };
  }

  /**
   * Keep CLI writes independent of any existing legacy IDE config.
   */
  protected override userConfigCandidates(): ReadonlyArray<readonly string[]> {
    return [[".gemini", "config", "mcp_config.json"]];
  }

  // ── Statusline surface (the `agy` custom status line) ─────────────────────
  // Wires settings.json `statusLine` = { enabled:true, command:<home-bin
  // statusline cmd> } through the SAME refcounted ownership ledger as configPatch
  // (the ledger primitives are surface-agnostic). antigravity-cli does NOT
  // advertise supportsConfigPatch, so — like qwen-code — this adapter performs the
  // set-if-absent write directly with the exported ledger primitives. Semantics
  // are identical to claude-code/qwen-code: never clobber a `statusLine`
  // agent-connector does not own (skip-warn), record prior state + owner
  // (refcounted across connectors), reversible by uninstallStatusline
  // (last-owner-verified delete).
  //
  // The home-bin command makes agy exec
  // `<homeBin> statusline antigravity-cli --connector <id>` on every refresh,
  // which re-imports the connector module and renders the line (runtime/
  // statusline-entrypoint). The status line lives in the GLOBAL
  // ~/.gemini/antigravity-cli/settings.json (agy has no project-scope statusLine),
  // so this surface is user-scope regardless of the install scope. No telemetry
  // in v1.

  /**
   * The `agy` settings.json that holds the statusLine config. LIVE-VERIFIED at
   * ~/.gemini/antigravity-cli/settings.json (the CLI's own global home — distinct
   * from the shared ~/.gemini/config/mcp_config.json the MCP surface writes). agy
   * stores statusLine as a GLOBAL UI setting with no project-scope variant, so the
   * path is scope-independent.
   */
  private statuslineSettingsPath(): string {
    return join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  }

  /** The statusLine config value agent-connector writes at `statusLine`. */
  private statuslineValue(ctx: InstallContext): JsonValue {
    const command = buildHomeBinStatuslineCommand(ctx.homeBinPath, HOST, ctx.connector.id);
    return { enabled: true, command };
  }

  override installStatusline(ctx: InstallContext): ChangeRecord[] {
    const { connector } = ctx;
    if (connector.statusline == null) {
      return [{ platform: this.id, action: "skip", detail: "connector declares no statusline" }];
    }
    if (connector.platforms[HOST]?.statusline === false) {
      return [{ platform: this.id, action: "skip", detail: `statusline disabled for ${HOST}` }];
    }
    return this.installOwnedJsonLeaf(ctx, {
      host: HOST,
      filePath: this.statuslineSettingsPath(),
      key: STATUSLINE_KEY,
      desired: this.statuslineValue(ctx),
      label: "statusline",
    });
  }

  override uninstallStatusline(ctx: InstallContext): ChangeRecord[] {
    return this.uninstallOwnedJsonLeaf(ctx, { host: HOST, key: STATUSLINE_KEY, label: "statusline" });
  }

  /**
   * Parse the `agy` statusLine stdin JSON into the normalized
   * {@link StatuslineContext}. agy pipes a JSON object on stdin
   * (model/context_window/workspace/…); fields the payload omits stay undefined.
   * `raw` keeps the verbatim payload (incl. version/agent_state/vcs/plan_tier/
   * quota/email/terminal_width). agy has no cost analog, so `ctx.cost` is left
   * undefined. LIVE-CAPTURED against agy v1.0.10 (see header / AgyStatuslineInput).
   */
  parseStatusInput(raw: unknown): StatuslineContext {
    const input = (raw ?? {}) as AgyStatuslineInput;

    const ctx: StatuslineContext = {
      host: HOST,
      capabilities: this.capabilities,
      raw,
    };
    // Stable session id: prefer conversation_id (the active agent conversation),
    // fall back to session_id (the capture showed them equal).
    const sessionId =
      typeof input.conversation_id === "string" && input.conversation_id !== ""
        ? input.conversation_id
        : typeof input.session_id === "string" && input.session_id !== ""
          ? input.session_id
          : undefined;
    if (sessionId !== undefined) ctx.sessionId = sessionId;
    // cwd: prefer the top-level cwd, else the workspace.current_dir.
    const cwd =
      typeof input.cwd === "string"
        ? input.cwd
        : typeof input.workspace?.current_dir === "string"
          ? input.workspace.current_dir
          : undefined;
    if (cwd !== undefined) ctx.cwd = cwd;
    if (typeof input.transcript_path === "string") ctx.transcriptPath = input.transcript_path;

    const model: { id?: string; displayName?: string } = {};
    if (typeof input.model?.id === "string") model.id = input.model.id;
    if (typeof input.model?.display_name === "string") model.displayName = input.model.display_name;
    if (model.id !== undefined || model.displayName !== undefined) ctx.model = model;

    const cw = input.context_window;
    if (cw) {
      const context: { usedTokens?: number; maxTokens?: number; percent?: number } = {};
      if (typeof cw.context_window_size === "number") context.maxTokens = cw.context_window_size;
      // agy's current_usage is an OBJECT (not a number like qwen) — used tokens are
      // the documented top-level total_input_tokens + total_output_tokens sum.
      if (
        typeof cw.total_input_tokens === "number" ||
        typeof cw.total_output_tokens === "number"
      ) {
        context.usedTokens = (cw.total_input_tokens ?? 0) + (cw.total_output_tokens ?? 0);
      }
      if (typeof cw.used_percentage === "number") context.percent = cw.used_percentage;
      if (
        context.usedTokens !== undefined ||
        context.maxTokens !== undefined ||
        context.percent !== undefined
      ) {
        ctx.context = context;
      }
    }
    // ctx.cost stays undefined: agy's status payload has no cost analog.
    return ctx;
  }

  /** Format the rendered status line into agy's native reply: stdout = line, exit 0. */
  formatStatusOutput(rendered: string): HookReply {
    return { exitCode: 0, stdout: rendered };
  }

  // ── Diagnostics: add the statusline check on top of the inherited IDE checks ─

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];

    // Statusline check: assert it when the connector declares a statusline AND it
    // is not disabled for this host, OR when the ownership ledger holds a
    // statusLine row this connector owns (the REGISTERED-connector path:
    // connectorFromMeta can't re-expose the render fn, so statusline comes back
    // undefined — but the ledger row proves the surface was wired). Mirrors
    // claude-code/qwen-code's "statusline wired" check.
    const settingsPath = this.statuslineSettingsPath();
    const connectorId = ctx.connector.id;
    const homeBin = ctx.homeBinPath;
    const statuslineLedgerOwned = ledgerEntriesOwnedBy(
      loadConfigPatchLedger(ctx.dataRoot),
      HOST,
      connectorId,
    ).some((e) => e.key === STATUSLINE_KEY);
    if (
      (ctx.connector.statusline != null || statuslineLedgerOwned) &&
      ctx.connector.platforms[HOST]?.statusline !== false
    ) {
      checks.push({
        name: `${this.name}: statusline wired`,
        check: () => {
          const settings = this.readJson<{ statusLine?: { command?: unknown } }>(settingsPath);
          const command = settings?.statusLine?.command;
          if (command === undefined) {
            return { status: "FAIL", detail: `statusLine not set in ${settingsPath}` };
          }
          if (
            typeof command === "string" &&
            isHomeBinStatuslineCommand(command, homeBin, connectorId)
          ) {
            return { status: "OK", detail: "statusLine command present" };
          }
          // Present but not ours — a non-AC statusLine we must never clobber.
          return {
            status: "FAIL",
            detail: `statusLine in ${settingsPath} is not agent-connector's (left untouched)`,
          };
        },
      });
    }
    return checks;
  }
}

export const adapter = new AntigravityCliAdapter();
export default adapter;
