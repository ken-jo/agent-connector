import { join } from "node:path";
import { buildHomeBinStatuslineCommand } from "../../core/spawn.js";
import type {
  ChangeRecord, CommandDef, HealthCheck, HookEventName, HookResponse, PlatformCapabilities,
  PlatformId, StatuslineContext, SubagentDef,
} from "../../core/types.js";
import { ScopedCliAdapter } from "../scoped-cli.js";
import claude from "../claude-code/index.js";
import type { HookReply, InstallContext, MemoryTarget, NormalizedEvent } from "../spi.js";
import { nestedHookDescriptor } from "../nested-hooks.js";

// https://docs.qoder.com/cli/hooks-reference — Qoder uses canonical event names.
// Stop and UserPromptSubmit have no matcher. Unspecified matchers match all.
const hooks = nestedHookDescriptor("qoder-cli", event =>
  event !== "Stop" && event !== "UserPromptSubmit",
);

export class QoderCliAdapter extends ScopedCliAdapter {
  readonly id: PlatformId = "qoder-cli";
  readonly name = "Qoder CLI";
  protected readonly settingsDir = ".qoder";
  protected readonly hookDescriptor = hooks;

  readonly capabilities: PlatformCapabilities = {
    // https://docs.qoder.com/cli/mcp-reference — ws takes a TCP object, not a ServerDef URL.
    transports: ["stdio", "http", "sse"],
    preToolUse: true, postToolUse: true, postToolUseFailure: true, permissionRequest: true,
    sessionStart: true, sessionEnd: true, userPromptSubmit: true, stop: true,
    notification: true, subagentStart: true, subagentStop: true, preCompact: true, postCompact: true,
    canModifyArgs: true, canModifyOutput: true, canInjectSessionContext: true,
    supportsNativeHooks: true,
    supportsCommands: true, supportsSkills: true, supportsSubagents: true, supportsMemory: true,
    supportsStatusline: true, statuslineMode: "command-stdin",
  };

  // The documented snake_case payload and permission/stop decisions match Claude's.
  parseEvent(event: HookEventName, raw: unknown): NormalizedEvent {
    return { ...claude.parseEvent(event, raw), hostPlatform: this.id };
  }

  formatReply(event: HookEventName, response: HookResponse): HookReply {
    if (event === "PostCompact" || event === "SessionEnd" || event === "Notification") {
      return { exitCode: 0 };
    }
    if (event === "PreCompact" && response.decision === "deny") {
      return { exitCode: 0, stdout: JSON.stringify({ decision: "block", reason: response.reason ?? "Blocked by hook" }) };
    }
    if (event === "PostToolUse" && response.decision === "modify" && response.updatedOutput !== undefined) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          hookSpecificOutput: { hookEventName: event, updatedToolOutput: response.updatedOutput },
        }),
      };
    }
    return claude.formatReply(event, response);
  }

  // https://docs.qoder.com/cli/memory — user guidance and per-project AGENTS.md.
  protected override memoryTargets(ctx: InstallContext): MemoryTarget[] {
    if (ctx.scope !== "user" || this.memoryOverride(ctx)?.path) return super.memoryTargets(ctx);
    return [{ path: join(this.getConfigDir(ctx), "AGENTS.md"), reason: "Qoder user memory" }];
  }

  // https://docs.qoder.com/cli/commands and /cli/subagent. Commands require a
  // description; agent access lists are YAML arrays rather than comma-separated strings.
  protected renderCommand(command: CommandDef) {
    return this.renderFrontmatterMd({
      name: command.name, description: command.description || command.name, ...command.extra,
    }, command.prompt);
  }

  protected renderAgent(agent: SubagentDef) {
    return this.renderFrontmatterMd({
      name: agent.name,
      description: agent.description || agent.name,
      ...(agent.tools?.allow && { tools: agent.tools.allow }),
      ...(agent.tools?.deny && { disallowedTools: agent.tools.deny }),
      ...(agent.model && { model: agent.model }),
      ...agent.extra,
    }, agent.prompt);
  }

  // https://docs.qoder.com/cli/settings-reference — statusLine receives session JSON.
  private statusCommand(ctx: InstallContext) {
    return buildHomeBinStatuslineCommand(ctx.homeBinPath, this.id, ctx.connector.id);
  }

  override installStatusline(ctx: InstallContext): ChangeRecord[] {
    if (!ctx.connector.statusline || ctx.connector.platforms[this.id]?.statusline === false) {
      return super.installStatusline(ctx);
    }
    return this.unsupportedScope(ctx) ?? this.installOwnedJsonLeaf(ctx, {
      host: this.id, key: "statusLine", label: "statusline", filePath: this.getServerConfigPath(ctx),
      desired: { type: "command", command: this.statusCommand(ctx) },
    });
  }

  override uninstallStatusline(ctx: InstallContext): ChangeRecord[] {
    return this.unsupportedScope(ctx) ?? this.uninstallOwnedJsonLeaf(ctx, { host: this.id, key: "statusLine", label: "statusline" });
  }

  parseStatusInput(raw: unknown): StatuslineContext {
    const parsed = claude.parseStatusInput(raw);
    const model = (raw as { model?: unknown } | null)?.model;
    return {
      ...parsed, host: this.id, capabilities: this.capabilities,
      ...(typeof model === "string" && { model: { id: model } }),
    };
  }

  formatStatusOutput(rendered: string): HookReply {
    return { exitCode: 0, stdout: rendered };
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];
    if (ctx.connector.statusline && ctx.connector.platforms[this.id]?.statusline !== false) {
      checks.push({
        name: "Qoder CLI: status line",
        check: () => {
          const settings = this.readJson<{ statusLine?: { command?: string } }>(this.getServerConfigPath(ctx));
          return settings?.statusLine?.command === this.statusCommand(ctx)
            ? { status: "OK" } : { status: "FAIL", detail: "missing statusLine.command" };
        },
      });
    }
    return checks;
  }
}

export const adapter = new QoderCliAdapter();
export default adapter;
