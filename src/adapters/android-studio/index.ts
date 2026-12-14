/**
 * Android Studio's built-in agent accepts remote MCP servers, project
 * AGENTS.md instructions and Agent Skills. ACP clients have their own adapters.
 * https://developer.android.com/studio/gemini/add-mcp-server
 * https://developer.android.com/studio/gemini/agent-files
 * https://developer.android.com/studio/gemini/skills
 * https://developer.android.com/studio/troubleshoot#directories
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { roamingAppData, xdgConfigHome } from "../../core/host-paths.js";
import type { ChangeRecord, DetectedPlatform, HealthCheck, PlatformId, ServerDef } from "../../core/types.js";
import { JsonMcpAdapter, jsonMcpCapabilities } from "../json-mcp.js";
import type { InstallContext } from "../spi.js";

export function androidStudioConfigRoot(): string {
  const base = process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support")
    : process.platform === "win32" ? roamingAppData() : xdgConfigHome();
  return join(base, "Google");
}

// Prefer the newest stable IDE profile. Use a preview only on preview-only installs.
// Never guess a version or create a profile for an IDE that hasn't been opened.
function profileDir(): string | undefined {
  const root = androidStudioConfigRoot();
  try {
    const profiles = readdirSync(root, { withFileTypes: true })
      .filter(entry => {
        // Remote MCP shipped with Otter 3 (2025.2.3). Profiles can omit the
        // patch version, so allow the 2025.2 family but skip older IDEs.
        const version = /^AndroidStudio(?:Preview)?(\d{4})\.(\d+)(?:\.\d+)*$/.exec(entry.name);
        if (!entry.isDirectory() || !version) return false;
        const year = Number(version[1]);
        return year > 2025 || (year === 2025 && Number(version[2]) >= 2);
      })
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    const selected = profiles.find(name => !name.startsWith("AndroidStudioPreview")) ?? profiles[0];
    return selected && join(root, selected);
  } catch {
    return undefined;
  }
}

export class AndroidStudioAdapter extends JsonMcpAdapter {
  readonly id: PlatformId = "android-studio";
  readonly name = "Android Studio";
  readonly capabilities = {
    interactionReceiver: "jetbrains" as const,
    ...jsonMcpCapabilities(["http", "sse"]),
    supportsSkills: true,
    // BaseAdapter manages project AGENTS.md and skips global instructions.
    supportsMemory: true,
  };

  // Quail 1+ also reads the cross-host .agents/skills directory. The
  // IDE-specific location keeps removal independent of other adapters.
  private skillsDir(ctx: InstallContext): string {
    return join(ctx.scope === "project" ? ctx.projectDir : homedir(), ".android-studio", "skills");
  }

  override installSkills(ctx: InstallContext): ChangeRecord[] {
    return this.installSkillsAt(ctx, this.skillsDir(ctx));
  }

  override uninstallSkills(ctx: InstallContext): ChangeRecord[] {
    return this.uninstallSkillsAt(ctx, this.skillsDir(ctx));
  }

  override getHealthChecks(ctx: InstallContext): readonly HealthCheck[] {
    const checks = [...super.getHealthChecks(ctx)];
    if (ctx.scope !== "user" && ctx.scope !== "project") return checks;
    if (ctx.connector.platforms[this.id]?.skills === false) return checks;
    const root = this.skillsDir(ctx);
    for (const skill of ctx.connector.skills) {
      const path = join(root, skill.name, "SKILL.md");
      checks.push({
        name: `${this.name}: skill ${skill.name} present`,
        check: () => ({ status: existsSync(path) ? "OK" : "FAIL", detail: path }),
      });
    }
    return checks;
  }

  detectInstalled(_projectDir: string): DetectedPlatform {
    const profile = profileDir();
    return this.detection(profile ? join(profile, "mcp.json") : androidStudioConfigRoot(), !!profile);
  }

  getServerConfigPath(_ctx: InstallContext): string {
    // Without an installed profile this is a diagnostic path only.
    return join(profileDir() ?? join(androidStudioConfigRoot(), "AndroidStudio<VERSION>"), "mcp.json");
  }

  protected override unsupportedReason(ctx: InstallContext): string | undefined {
    if (ctx.scope === "project") return "Android Studio MCP is user-scoped. Retry with --scope user.";
    if (!profileDir()) return "Open Android Studio Otter 3 or later to create an MCP-capable profile, then retry.";
  }

  protected override renderServer(ctx: InstallContext, server: ServerDef): Record<string, unknown> {
    const { url, ...rest } = super.renderServer(ctx, server);
    return { [server.transport === "http" ? "httpUrl" : "url"]: url, ...rest };
  }
}

export const adapter = new AndroidStudioAdapter();
export default adapter;
