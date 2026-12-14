/** Shared JSON object-map MCP lifecycle. Hosts supply their own path and dialect. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensureDir } from "../core/paths.js";
import { assertConnectorId } from "../core/ids.js";
import { resolveEnvRefs } from "../core/interpolate.js";
import { buildWrappedStdio } from "../core/spawn.js";
import type {
  ChangeRecord,
  DetectedPlatform,
  HealthCheck,
  HookParadigm,
  PlatformCapabilities,
  ServerDef,
  Transport,
} from "../core/types.js";
import { BaseAdapter } from "./base.js";
import type { InstallContext } from "./spi.js";

export function jsonMcpCapabilities(transports: Transport[]): PlatformCapabilities {
  return {
    transports,
    preToolUse: false,
    postToolUse: false,
    preCompact: false,
    sessionStart: false,
    sessionEnd: false,
    userPromptSubmit: false,
    stop: false,
    notification: false,
    canModifyArgs: false,
    canModifyOutput: false,
    canInjectSessionContext: false,
  };
}

export abstract class JsonMcpAdapter extends BaseAdapter {
  readonly paradigm: HookParadigm = "mcp-only";
  protected readonly rootKey: string = "mcpServers";

  protected detection(
    path: string,
    installed: boolean,
    scope: "user" | "project" = "user",
  ): DetectedPlatform {
    return {
      id: this.id,
      name: this.name,
      installed,
      paradigm: this.paradigm,
      capabilities: this.capabilities,
      configPath: path,
      scope,
      confidence: installed ? "high" : "low",
      reason: installed
        ? `found ${this.name} (${scope}), MCP config: ${path}`
        : `no ${this.name} installation detected for ${path}`,
    };
  }

  getConfigDir(ctx: InstallContext): string {
    return dirname(this.getServerConfigPath(ctx));
  }

  getHookConfigPath(ctx: InstallContext): string {
    return this.getServerConfigPath(ctx);
  }

  /** Prevent unsupported scopes or unresolved paths from reaching any writer. */
  protected unsupportedReason(_ctx: InstallContext): string | undefined {
    return undefined;
  }

  private pathIssue(ctx: InstallContext): string | undefined {
    if (ctx.scope !== "user" && ctx.scope !== "project") {
      return `${this.name} does not support --scope ${ctx.scope}`;
    }
    return this.unsupportedReason(ctx);
  }

  override backupSettings(ctx: InstallContext): string | null {
    return this.pathIssue(ctx) ? null : super.backupSettings(ctx);
  }

  // All these settings files require a top-level JSON object. A valid array or
  // primitive cannot retain named keys when serialized back to disk.
  protected override isPresentButUnparseable(path: string): boolean {
    const config = this.readJson<unknown>(path);
    if (config === null) return super.isPresentButUnparseable(path);
    return typeof config !== "object" || Array.isArray(config);
  }

  protected interpolate(value: string): string {
    return resolveEnvRefs(value);
  }

  private values(input: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, this.interpolate(value)]));
  }

  protected renderServer(ctx: InstallContext, server: ServerDef): Record<string, unknown> {
    if (server.transport !== "stdio") {
      const entry: Record<string, unknown> = { url: this.interpolate(server.url ?? "") };
      if (server.headers) entry.headers = this.values(server.headers);
      return entry;
    }
    const { command, args } = buildWrappedStdio(
      ctx, server, this.id, server.command ?? "", [...(server.args ?? [])],
    );
    const entry: Record<string, unknown> = { command: this.interpolate(command) };
    if (args.length) entry.args = args.map(arg => this.interpolate(arg));
    if (server.env) entry.env = this.values(server.env);
    return entry;
  }

  private effectiveServer(ctx: InstallContext): ServerDef | undefined {
    const { connector } = ctx;
    const override = connector.platforms[this.id]?.server;
    if (!connector.server || override === false) return undefined;
    return override ? { ...connector.server, ...override } : connector.server;
  }

  /** Validate after overrides so transport switches also require their own endpoint. */
  private registrationIssue(ctx: InstallContext, server?: ServerDef): string | undefined {
    const reason = this.pathIssue(ctx);
    if (reason) return reason;
    if (ctx.connector.platforms[this.id]?.server === false) {
      return `server registration disabled for ${this.id}`;
    }
    // Synthetic ID-only uninstall has no server definition.
    if (!server) return;
    if (!this.capabilities.transports.includes(server.transport)) {
      return `${this.name} cannot register ${server.transport}. Supported transports: ${this.capabilities.transports.join(", ")}`;
    }
    const field = server.transport === "stdio" ? "command" : "url";
    const endpoint = server[field];
    if (typeof endpoint !== "string" || !this.interpolate(endpoint).trim()) {
      return `${this.name} needs a non-empty ${field} for ${server.transport}`;
    }
  }

  installServer(ctx: InstallContext): ChangeRecord[] {
    const server = this.effectiveServer(ctx);
    if (!server) {
      return [{
        platform: this.id,
        action: "skip",
        detail: ctx.connector.server ? `server registration disabled for ${this.id}` : "connector declares no MCP server",
      }];
    }
    const reason = this.registrationIssue(ctx, server);
    if (reason) return [{ platform: this.id, action: "warn", detail: reason }];
    return [this.upsertServerInJson(
      this.getServerConfigPath(ctx), this.rootKey, ctx.connector.id, this.renderServer(ctx, server), ctx.dryRun,
    )];
  }

  uninstallServer(ctx: InstallContext): ChangeRecord[] {
    const reason = this.registrationIssue(ctx, this.effectiveServer(ctx));
    if (reason) return [{ platform: this.id, action: "skip", detail: reason }];
    return [this.removeServerFromJson(
      this.getServerConfigPath(ctx), this.rootKey, ctx.connector.id, ctx.dryRun,
    )];
  }

  installHooks(_ctx: InstallContext): ChangeRecord[] {
    return [{ platform: this.id, action: "skip", detail: `hooks unavailable for ${this.name}` }];
  }

  uninstallHooks(_ctx: InstallContext): ChangeRecord[] {
    return [{ platform: this.id, action: "skip", detail: `hooks unavailable for ${this.name}` }];
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const { connector } = ctx;
    const server = this.effectiveServer(ctx);
    if (!server) return [];
    return [{
      name: `${this.name}: MCP server registered`,
      check: () => {
        const reason = this.registrationIssue(ctx, server);
        if (reason) return { status: "FAIL", detail: reason };
        const path = this.getServerConfigPath(ctx);
        const bucket = this.readJson(path)?.[this.rootKey];
        const present = bucket && typeof bucket === "object" && !Array.isArray(bucket)
          && Object.hasOwn(bucket, connector.id);
        return present
          ? { status: "OK", detail: `${this.rootKey}.${connector.id} present` }
          : { status: "FAIL", detail: `missing ${this.rootKey}.${connector.id} in ${path}` };
      },
    }];
  }
}

/** Desktop apps accept imported skills but do not expose an automatic install directory. */
export abstract class DesktopMcpAdapter extends JsonMcpAdapter {
  protected abstract configPath(): string;
  protected abstract readonly skillImport: string;
  protected abstract readonly skillRemoval: string;

  detectInstalled(_projectDir: string): DetectedPlatform {
    const path = this.configPath();
    return this.detection(path, existsSync(dirname(path)));
  }

  getServerConfigPath(_ctx: InstallContext): string {
    return this.configPath();
  }

  protected override unsupportedReason(ctx: InstallContext): string | undefined {
    if (ctx.scope !== "user") return `${this.name} only supports --scope user`;
  }

  override installSkills(ctx: InstallContext): ChangeRecord[] {
    return this.syncExports(ctx, false);
  }

  override uninstallSkills(ctx: InstallContext): ChangeRecord[] {
    return this.syncExports(ctx, true);
  }

  // The desktop exports are user-visible. Refuse to replace or delete files
  // that have no ownership stamp or have changed since the last export.
  protected syncExportFile(path: string, bytes: Buffer | undefined, dryRun: boolean): ChangeRecord {
    const stamp = join(dirname(path), `.${basename(path)}.sha256`);
    const symlink = this.symlinkPathWarning(path) ?? this.symlinkPathWarning(stamp);
    if (symlink) return symlink;
    const detail = `skill export ${basename(path)}`;
    const exists = existsSync(path);
    const stamped = existsSync(stamp);
    const recorded = stamped && statSync(stamp).isFile() ? readFileSync(stamp, "utf8") : undefined;
    const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
    if ((stamped && !recorded?.match(/^[a-f0-9]{64}$/)) ||
        (exists && (!recorded || !statSync(path).isFile() || digest(readFileSync(path)) !== recorded))) {
      return { platform: this.id, action: "warn", path, detail: `${detail} has local changes, left intact` };
    }
    if (!bytes) {
      const change = this.removeManagedFile(path, dryRun, detail);
      if (recorded && change.action !== "warn") this.removeManagedFile(stamp, dryRun);
      return change;
    }
    const hash = digest(bytes);
    const action = !exists ? "create" : recorded === hash ? "skip" : "update";
    if (!dryRun && action !== "skip") {
      ensureDir(dirname(path));
      writeFileSync(path, bytes);
      this.writeManagedFile(stamp, hash, false);
    }
    return { platform: this.id, action, path, detail };
  }

  protected override writeContentFile(path: string, contents: string, dryRun: boolean): ChangeRecord {
    return this.syncExportFile(path, Buffer.from(contents), dryRun);
  }

  protected override removeContentFile(path: string, dryRun: boolean): ChangeRecord {
    return this.syncExportFile(path, undefined, dryRun);
  }

  protected exportSkills(ctx: InstallContext, dir: string, remove: boolean): ChangeRecord[] {
    return remove ? this.uninstallSkillsAt(ctx, dir) : this.installSkillsAt(ctx, dir);
  }

  private exportDir(ctx: InstallContext): string {
    return join(ctx.dataRoot, "exports", this.id, assertConnectorId(ctx.connector.id));
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];
    if (ctx.scope === "user" && ctx.connector.skills.length && ctx.connector.platforms[this.id]?.skills !== false) {
      checks.push({
        name: `${this.name}: local skill exports`,
        check: () => {
          const changes = this.exportSkills({ ...ctx, dryRun: true }, this.exportDir(ctx), false);
          const drift = changes.find(change => change.action !== "skip");
          return drift
            ? { status: "FAIL", detail: `missing or changed export: ${drift.path ?? drift.detail}` }
            : { status: "OK", detail: `Local exports ready. ${this.skillImport}` };
        },
      });
    }
    return checks;
  }

  private syncExports(ctx: InstallContext, remove: boolean): ChangeRecord[] {
    const { connector } = ctx;
    if (connector.platforms[this.id]?.skills === false || !connector.skills.length) {
      return [{ platform: this.id, action: "skip", detail: `no enabled skills for ${this.id}` }];
    }
    const reason = this.unsupportedReason(ctx);
    if (reason) return [{ platform: this.id, action: remove ? "skip" : "warn", detail: reason }];
    const dir = this.exportDir(ctx);
    const changes = this.exportSkills(ctx, dir, remove);
    if (changes.some(change => change.path && change.action !== "warn")) {
      changes.push({
        platform: this.id,
        action: "skip",
        manualStep: true,
        detail: remove
          ? `Manual skill removal: ${this.skillRemoval} Only local exports in ${dir} are managed here.`
          : `Manual skill import: ${this.skillImport} Export directory: ${dir}`,
      });
    }
    return changes;
  }
}
