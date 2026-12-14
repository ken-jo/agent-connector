/**
 * Visual Studio for Windows reads several shared files. Project writes target
 * its private .vs directory so they never overwrite VS Code or Cursor settings.
 * https://learn.microsoft.com/en-us/visualstudio/ide/mcp-servers
 * https://learn.microsoft.com/en-us/visualstudio/ide/copilot-chat-context
 * https://learn.microsoft.com/en-us/visualstudio/ide/copilot-agent-skills
 * https://learn.microsoft.com/en-us/visualstudio/ide/copilot-specialized-agents
 * https://docs.github.com/en/copilot/reference/customization-cheat-sheet
 * Visual Studio supports prompt files but has no native Copilot hook events.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { localAppData, roamingAppData } from "../../core/host-paths.js";
import type { ChangeRecord, DetectedPlatform, HealthCheck, PlatformId, ServerDef } from "../../core/types.js";
import { JsonMcpAdapter, jsonMcpCapabilities } from "../json-mcp.js";
import vscode from "../vscode-copilot/index.js";
import type { InstallContext, MemoryTarget } from "../spi.js";

export class VisualStudioCopilotAdapter extends JsonMcpAdapter {
  readonly id: PlatformId = "visual-studio-copilot";
  readonly name = "Visual Studio Copilot";
  readonly capabilities = {
    ...jsonMcpCapabilities(["stdio", "http", "sse"]),
    supportsCommands: true,
    supportsSkills: true,
    supportsSubagents: true,
    supportsMemory: true,
  };
  protected override readonly rootKey = "servers";

  detectInstalled(projectDir: string): DetectedPlatform {
    // ~/.mcp.json and .vscode/mcp.json are shared by other clients.
    const user = [localAppData(), roamingAppData()].some(base =>
      existsSync(join(base, "Microsoft", "VisualStudio")),
    );
    if (!user && existsSync(join(projectDir, ".vs"))) {
      return this.detection(join(projectDir, ".vs", "mcp.json"), true, "project");
    }
    return this.detection(join(homedir(), ".mcp.json"), user);
  }

  getServerConfigPath(ctx: InstallContext): string {
    return ctx.scope === "project"
      ? join(ctx.projectDir, ".vs", "mcp.json")
      : join(homedir(), ".mcp.json");
  }

  protected override unsupportedReason(ctx: InstallContext): string | undefined {
    if (ctx.scope !== "user") return;
    const config = this.readJson(this.getServerConfigPath(ctx));
    if (config && typeof config === "object" && "mcpServers" in config && !("servers" in config)) {
      return "The existing ~/.mcp.json uses another client's mcpServers format. Use --scope project for Visual Studio.";
    }
  }

  protected override renderServer(ctx: InstallContext, server: ServerDef): Record<string, unknown> {
    return { type: server.transport, ...super.renderServer(ctx, server) };
  }

  protected override memoryTargets(ctx: InstallContext): MemoryTarget[] {
    if (this.memoryOverride(ctx)?.path) return super.memoryTargets(ctx);
    return [{
      path: join(ctx.scope === "project" ? join(ctx.projectDir, ".github") : homedir(), "copilot-instructions.md"),
      reason: "Visual Studio Copilot custom instructions",
    }];
  }

  // VS 18.12+ shares its default personal agent and skill directories with Copilot CLI.
  private contentRoot(ctx: InstallContext): string {
    return ctx.scope === "project" ? join(ctx.projectDir, ".github") : join(homedir(), ".copilot");
  }

  override installSkills(ctx: InstallContext): ChangeRecord[] {
    return this.installSkillsAt(ctx, join(this.contentRoot(ctx), "skills"));
  }

  override uninstallSkills(ctx: InstallContext): ChangeRecord[] {
    return this.uninstallSkillsAt(ctx, join(this.contentRoot(ctx), "skills"));
  }

  // Project prompts are the same files VS Code writes. Reuse its writer and
  // isolate the two platforms' opt-outs so the generated content stays identical.
  private prompts(ctx: InstallContext, remove: boolean): ChangeRecord[] {
    if (!ctx.connector.commands.length || ctx.connector.platforms[this.id]?.commands === false) {
      return [{ platform: this.id, action: "skip", detail: "no enabled prompt files" }];
    }
    if (ctx.scope !== "project") {
      return [{ platform: this.id, action: remove ? "skip" : "warn",
        detail: "Visual Studio prompt files require --scope project." }];
    }
    const project = { ...ctx, connector: { ...ctx.connector, platforms: {} } };
    const changes = remove ? vscode.uninstallCommands(project) : vscode.installCommands(project);
    return changes.map(change => ({ ...change, platform: this.id }));
  }

  override installCommands(ctx: InstallContext): ChangeRecord[] {
    return this.prompts(ctx, false);
  }

  override uninstallCommands(ctx: InstallContext): ChangeRecord[] {
    return this.prompts(ctx, true);
  }

  private agentPath(ctx: InstallContext, name: string): string {
    return join(this.contentRoot(ctx), "agents", `${name}.agent.md`);
  }

  private customAgents(ctx: InstallContext, remove: boolean): ChangeRecord[] {
    if (!ctx.connector.subagents.length || ctx.connector.platforms[this.id]?.subagents === false) {
      return [{ platform: this.id, action: "skip", detail: "no enabled custom agents" }];
    }
    return ctx.connector.subagents.map(agent => {
      const path = this.agentPath(ctx, agent.name);
      if (remove) return this.removeContentFile(path, ctx.dryRun);
      // Visual Studio expects tool names in a YAML array.
      const contents = this.renderFrontmatterMd({
        name: agent.name,
        description: agent.description,
        ...(agent.tools?.allow?.length ? { tools: agent.tools.allow } : {}),
        ...(agent.model ? { model: agent.model } : {}),
        ...agent.extra,
      }, agent.prompt);
      return this.writeContentFile(path, contents, ctx.dryRun);
    });
  }

  override installSubagents(ctx: InstallContext): ChangeRecord[] {
    return this.customAgents(ctx, false);
  }

  override uninstallSubagents(ctx: InstallContext): ChangeRecord[] {
    return this.customAgents(ctx, true);
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];
    const flags = ctx.connector.platforms[this.id];
    const root = this.contentRoot(ctx);
    const checkFile = (label: string, path: string) => checks.push({
      name: `${this.name}: ${label} present`,
      check: () => ({ status: existsSync(path) ? "OK" : "FAIL", detail: path }),
    });
    if (ctx.scope === "project" && flags?.commands !== false) {
      for (const cmd of ctx.connector.commands) {
        checkFile(`prompt ${cmd.name}`, join(root, "prompts", `${cmd.name}.prompt.md`));
      }
    }
    if (flags?.skills !== false) {
      for (const skill of ctx.connector.skills) {
        checkFile(`skill ${skill.name}`, join(root, "skills", skill.name, "SKILL.md"));
      }
    }
    if (flags?.subagents !== false) {
      for (const agent of ctx.connector.subagents) {
        checkFile(`agent ${agent.name}`, this.agentPath(ctx, agent.name));
      }
    }
    return checks;
  }
}

export const adapter = new VisualStudioCopilotAdapter();
export default adapter;
