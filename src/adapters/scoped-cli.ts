import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { buildHomeBinHookCommand } from "../core/spawn.js";
import type {
  ChangeRecord, CommandDef, DetectedPlatform, HealthCheck, ServerDef, SubagentDef,
} from "../core/types.js";
import type { HookMergeDescriptor } from "./base.js";
import { JsonMcpAdapter } from "./json-mcp.js";
import type { HookGroup } from "./nested-hooks.js";
import type { InstallContext } from "./spi.js";

/** Auggie and Qoder share a settings.json layout and sibling Markdown directories. */
export abstract class ScopedCliAdapter extends JsonMcpAdapter {
  override readonly paradigm = "json-stdio" as const;
  protected abstract readonly settingsDir: string;
  protected abstract readonly hookDescriptor: HookMergeDescriptor<HookGroup>;
  protected abstract renderCommand(command: CommandDef): string;
  protected abstract renderAgent(agent: SubagentDef): string;

  protected unsupportedScope(ctx: InstallContext): ChangeRecord[] | undefined {
    if (ctx.scope === "project" || ctx.scope === "user") return;
    return [{ platform: this.id, action: "warn", detail: `${this.name} does not support --scope ${ctx.scope}` }];
  }

  getServerConfigPath(ctx: InstallContext): string {
    const root = ctx.scope === "project" ? ctx.projectDir : homedir();
    return join(root, this.settingsDir, "settings.json");
  }

  detectInstalled(projectDir: string): DetectedPlatform {
    const user = join(homedir(), this.settingsDir);
    const project = join(projectDir, this.settingsDir);
    const installed = existsSync(user);
    if (!installed && existsSync(project)) {
      return this.detection(join(project, "settings.json"), true, "project");
    }
    return this.detection(join(user, "settings.json"), installed);
  }

  protected override renderServer(ctx: InstallContext, server: ServerDef): Record<string, unknown> {
    const entry = super.renderServer(ctx, server);
    return server.transport === "stdio" ? entry : { type: server.transport, ...entry };
  }

  private pendingHooks({ connector }: InstallContext) {
    const override = connector.platforms[this.id];
    const normalized = override?.hooks === false ? [] : connector.hookEvents;
    const native = this.capabilities.supportsNativeHooks ? override?.nativeHooks : undefined;
    return [
      ...normalized.map(event => ({ event, matcher: connector.hooks[event]?.matcher ?? "" })),
      ...Object.entries(native ?? {}).map(([event, def]) => ({ event, matcher: def.matcher ?? "" })),
    ];
  }

  override installHooks(ctx: InstallContext): ChangeRecord[] {
    const unsupported = this.unsupportedScope(ctx);
    if (unsupported) return unsupported;
    const pending = this.pendingHooks(ctx);
    if (!pending.length) return [{ platform: this.id, action: "skip", detail: "no enabled hooks" }];
    const path = this.getHookConfigPath(ctx);
    const symlink = this.symlinkPathWarning(path);
    if (symlink) return [symlink];
    if (this.isPresentButUnparseable(path)) {
      return [{ platform: this.id, action: "warn", path, detail: `invalid ${this.name} settings.json` }];
    }
    return this.upsertHookEntries(ctx, path, pending, this.hookDescriptor);
  }

  override uninstallHooks(ctx: InstallContext): ChangeRecord[] {
    return this.unsupportedScope(ctx)
      ?? this.removeHookEntries(ctx, this.getHookConfigPath(ctx), this.hookDescriptor);
  }

  private markdown(ctx: InstallContext, kind: "commands" | "subagents", remove = false): ChangeRecord[] {
    const unsupported = this.unsupportedScope(ctx);
    if (unsupported) return unsupported;
    const { connector, dryRun } = ctx;
    if (!connector[kind].length || connector.platforms[this.id]?.[kind] === false) {
      return [{ platform: this.id, action: "skip", detail: `no enabled ${kind}` }];
    }
    const root = join(this.getConfigDir(ctx), kind === "commands" ? "commands" : "agents");
    const file = (name: string, contents: string): ChangeRecord => {
      const path = this.resolveWithin(root, name + ".md");
      if (!path) return { platform: this.id, action: "warn", detail: `invalid ${kind} name "${name}"` };
      const warning = this.symlinkPathWarning(path);
      if (warning) return warning;
      // A user-defined command or edited subagent can share the same filename.
      if (existsSync(path) && (!statSync(path).isFile() || readFileSync(path, "utf8") !== contents)) {
        return { platform: this.id, action: "warn", path, detail: "existing content differs, left untouched" };
      }
      return remove ? this.removeContentFile(path, dryRun) : this.writeContentFile(path, contents, dryRun);
    };
    return kind === "commands"
      ? connector.commands.map(cmd => file(cmd.name, this.renderCommand(cmd)))
      : connector.subagents.map(agent => file(agent.name, this.renderAgent(agent)));
  }

  override installCommands(ctx: InstallContext) { return this.markdown(ctx, "commands"); }
  override uninstallCommands(ctx: InstallContext) { return this.markdown(ctx, "commands", true); }
  override installSubagents(ctx: InstallContext) { return this.markdown(ctx, "subagents"); }
  override uninstallSubagents(ctx: InstallContext) { return this.markdown(ctx, "subagents", true); }

  override installSkills(ctx: InstallContext) {
    return this.unsupportedScope(ctx) ?? this.installSkillsAt(ctx, join(this.getConfigDir(ctx), "skills"));
  }

  override uninstallSkills(ctx: InstallContext) {
    return this.unsupportedScope(ctx) ?? this.uninstallSkillsAt(ctx, join(this.getConfigDir(ctx), "skills"));
  }

  override installMemory(ctx: InstallContext) {
    return this.unsupportedScope(ctx) ?? super.installMemory(ctx);
  }

  override uninstallMemory(ctx: InstallContext) {
    return this.unsupportedScope(ctx) ?? super.uninstallMemory(ctx);
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];
    const { connector } = ctx;
    const { mapEvent } = this.hookDescriptor;
    // Share one settings snapshot across all hook events in this diagnostic run.
    let config: { hooks?: Record<string, HookGroup[]> } | null | undefined;
    for (const { event } of this.pendingHooks(ctx)) {
      const native = mapEvent ? mapEvent(event) : event;
      if (!native) continue;
      checks.push({
        name: `${this.name}: hooks.${native}`,
        check: () => {
          if (config === undefined) config = this.readJson(this.getHookConfigPath(ctx));
          const bucket = config?.hooks?.[native];
          const command = buildHomeBinHookCommand(ctx.homeBinPath, this.id, event, connector.id);
          const registered = Array.isArray(bucket) && bucket.some(group =>
            Array.isArray(group?.hooks) && group.hooks.some(h => h?.command === command),
          );
          return registered ? { status: "OK", detail: native } : { status: "FAIL", detail: `missing ${native}` };
        },
      });
    }
    const root = this.getConfigDir(ctx);
    for (const kind of ["commands", "skills", "subagents"] as const) {
      if (connector.platforms[this.id]?.[kind] === false) continue;
      for (const { name } of connector[kind]) {
        const path = kind === "skills"
          ? join(root, "skills", name, "SKILL.md")
          : join(root, kind === "commands" ? kind : "agents", name + ".md");
        checks.push({
          name: `${this.name}: ${kind}/${name}`,
          check: () => existsSync(path) ? { status: "OK", detail: path } : { status: "FAIL", detail: path },
        });
      }
    }
    return checks;
  }
}
