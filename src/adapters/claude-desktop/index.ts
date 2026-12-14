/**
 * Claude Desktop launches stdio servers from its own user settings. Remote
 * connectors and MCPB extensions have separate installation flows.
 * https://py.sdk.modelcontextprotocol.io/get-started/real-host/
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { localAppData, roamingAppData, xdgConfigHome } from "../../core/host-paths.js";
import type { ChangeRecord, PlatformId, SkillDef } from "../../core/types.js";
import { renderSkillMd } from "../claude-code/render.js";
import { DesktopMcpAdapter, jsonMcpCapabilities } from "../json-mcp.js";
import type { InstallContext } from "../spi.js";

const CONFIG = "claude_desktop_config.json";

/** Reuse existing Windows packaged-app configs. Fresh installs use the SDK path. */
export function windowsDesktopConfig(): string {
  const local = localAppData();
  // Existing files only, as reported for MSIX 3.x and 1.x respectively.
  // https://github.com/anthropics/claude-code/issues/103860
  // https://github.com/anthropics/claude-code/issues/26073
  const current = join(local, "Claude-Data", "claude_pzs8sxrjxfjjc", CONFIG);
  const legacy = join(local, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude", CONFIG);
  return [current, legacy].find(path => existsSync(path)) ?? join(roamingAppData(), "Claude", CONFIG);
}

// https://support.claude.com/en/articles/12512198-how-to-create-custom-skills
// Archive only declared files, never stray files in a local skill directory.
function skillZip(skill: SkillDef): Buffer {
  const files: Record<string, Uint8Array> = {
    [`${skill.name}/SKILL.md`]: Buffer.from(renderSkillMd(skill)),
  };
  for (const [relative, contents] of Object.entries(skill.resources ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const name = relative.replaceAll("\\", "/");
    if (name.split("/").some(part => !part || part === "." || part === "..")
        || name.includes(":") || name.toLowerCase() === "skill.md") {
      throw new Error(`invalid ZIP resource path: ${relative}`);
    }
    files[`${skill.name}/${name}`] = Buffer.from(contents);
  }
  // Fixed timestamps make re-export byte-identical.
  return Buffer.from(zipSync(files, { mtime: new Date(1980, 0, 1) }));
}

export class ClaudeDesktopAdapter extends DesktopMcpAdapter {
  readonly id: PlatformId = "claude-desktop";
  readonly name = "Claude Desktop";
  readonly capabilities = { ...jsonMcpCapabilities(["stdio"]), supportsSkills: true };

  // https://support.claude.com/en/articles/12512180-use-skills-in-claude
  protected readonly skillImport = "Upload each ZIP in Claude → Plugins → Add → Upload plugin (or Customize → Skills) and enable it.";
  protected readonly skillRemoval = "Remove uploaded skills in Claude → Plugins or Customize → Skills.";

  protected configPath(): string {
    if (process.platform === "win32") return windowsDesktopConfig();
    const base = process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : xdgConfigHome();
    return join(base, "Claude", CONFIG);
  }

  protected override exportSkills(ctx: InstallContext, dir: string, remove: boolean): ChangeRecord[] {
    return ctx.connector.skills.map(skill => {
      const path = this.resolveWithin(dir, `${skill.name}.zip`);
      if (!path || !/^[a-z0-9-]+$/.test(skill.name)) {
        return { platform: this.id, action: "warn", detail: `invalid skill name "${skill.name}"` };
      }
      return this.syncExportFile(path, remove ? undefined : skillZip(skill), ctx.dryRun);
    });
  }
}

export const adapter = new ClaudeDesktopAdapter();
export default adapter;
