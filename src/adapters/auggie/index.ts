import { join } from "node:path";
import { rewriteEnvRefs } from "../../core/interpolate.js";
import type {
  CommandDef, HookEventName, HookResponse, PlatformCapabilities, PlatformId, SubagentDef,
} from "../../core/types.js";
import { renderCommandMd, renderSubagentMd } from "../claude-code/render.js";
import { toolResponseToString } from "../claude-code/wire.js";
import { nestedHookDescriptor } from "../nested-hooks.js";
import type { HookReply, InstallContext, MemoryTarget, NormalizedEvent } from "../spi.js";
import { ScopedCliAdapter } from "../scoped-cli.js";

// https://docs.augmentcode.com/cli/hooks.md
// Only tool events are synchronous. PromptSubmit is the native event key,
// while the installed home-bin command dispatches canonical UserPromptSubmit.
const events = new Map<string, string>([
  ["PreToolUse", "PreToolUse"], ["PostToolUse", "PostToolUse"],
  ["SessionStart", "SessionStart"], ["SessionEnd", "SessionEnd"],
  ["UserPromptSubmit", "PromptSubmit"], ["Stop", "Stop"], ["Notification", "Notification"],
]);

const descriptor = nestedHookDescriptor(
  "auggie",
  event => event === "PreToolUse" || event === "PostToolUse",
  events,
);

// https://docs.augmentcode.com/cli/integrations.md
export class AuggieAdapter extends ScopedCliAdapter {
  readonly id: PlatformId = "auggie";
  readonly name = "Auggie CLI";
  protected readonly settingsDir = ".augment";
  protected readonly hookDescriptor = descriptor;
  readonly capabilities: PlatformCapabilities = {
    transports: ["stdio", "http", "sse"],
    preCompact: false,
    canModifyOutput: false,
    canInjectSessionContext: false,
    nativeServerEnvInterpolation: true,
    preToolUse: true,
    postToolUse: true,
    sessionStart: true,
    sessionEnd: true,
    userPromptSubmit: true,
    stop: true,
    notification: true,
    canModifyArgs: true,
    supportsCommands: true,
    supportsSkills: true,
    supportsSubagents: true,
    supportsMemory: true,
  };

  protected override interpolate(value: string): string {
    return rewriteEnvRefs(value, (name, fallback) =>
      "${" + name + (fallback === undefined ? "" : ":-" + fallback) + "}",
    );
  }

  parseEvent(event: HookEventName, raw: unknown): NormalizedEvent {
    const input = (raw ?? {}) as Record<string, unknown>;
    const field = (key: string) => typeof input[key] === "string" ? input[key] : "";
    const root = Array.isArray(input.workspace_roots) ? input.workspace_roots[0] : undefined;
    const base = {
      hostPlatform: this.id, connectorId: field("connector"), sessionId: field("conversation_id"),
      projectDir: field("cwd") || (typeof root === "string" ? root : undefined), raw,
    };
    switch (event) {
      case "SessionStart": return { ...base, source: "startup" };
      case "UserPromptSubmit": return { ...base, prompt: field("user_prompt") };
      case "Notification": return { ...base, message: field("notification_message") };
      case "PreToolUse":
      case "PostToolUse": {
        const args = input.tool_input;
        const tool = {
          ...base, toolName: field("tool_name"),
          toolInput: args && typeof args === "object" && !Array.isArray(args)
            ? args as Record<string, unknown> : {},
        };
        return event === "PreToolUse" ? tool : {
          ...tool, isError: input.tool_is_error === true || !!input.tool_error,
          toolOutput: toolResponseToString(input.tool_output ?? input.tool_error ?? input.tool_result),
        };
      }
      default: return base;
    }
  }

  formatReply(event: HookEventName, response: HookResponse): HookReply {
    const reply = (output: Record<string, unknown>) => ({
      exitCode: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...output } }),
    });
    if (event === "PreToolUse") {
      // Auggie supports deny only. An unrepresentable ask must not grant permission.
      if (response.decision === "deny" || response.decision === "ask") {
        return reply({
          permissionDecision: "deny",
          permissionDecisionReason: response.reason ?? "Tool requires approval",
        });
      }
      if (response.decision === "modify" && response.updatedInput) {
        return reply({ updatedInput: response.updatedInput });
      }
    }
    if (event === "PostToolUse") {
      const context = response.additionalContext ?? (response.decision === "deny" ? response.reason : undefined);
      if (context) return reply({ additionalContext: context });
    }
    return { exitCode: 0, stdout: "" };
  }

  // https://docs.augmentcode.com/cli/rules.md — untyped rules default to always_apply.
  protected override memoryTargets(ctx: InstallContext): MemoryTarget[] {
    if (ctx.scope !== "project" && ctx.scope !== "user") return [];
    if (this.memoryOverride(ctx)?.path) return super.memoryTargets(ctx);
    return [{
      path: join(this.getConfigDir(ctx), "rules", "agent-connector.md"),
      reason: "Auggie always-apply rules",
    }];
  }

  // https://docs.augmentcode.com/cli/custom-commands.md
  protected renderCommand(command: CommandDef) {
    return renderCommandMd({ ...command, tools: undefined });
  }

  // https://docs.augmentcode.com/cli/subagents.md
  protected renderAgent(agent: SubagentDef): string {
    const deny = agent.tools?.deny;
    const readonlyTools = ["read", "grep", "find", "ls"];
    const allow = agent.readonly
      ? readonlyTools.filter(tool => !agent.tools?.allow || agent.tools.allow.includes(tool))
      : agent.tools?.allow;
    return renderSubagentMd({
      ...agent,
      model: agent.model === "inherit" ? undefined : agent.model,
      tools: { allow },
      extra: {
        ...agent.extra,
        ...(deny?.length ? { disabled_tools: deny } : {}),
        ...(agent.readonly && !allow?.length ? { tools: [] } : {}),
      },
    });
  }
}

export const adapter = new AuggieAdapter();
export default adapter;
