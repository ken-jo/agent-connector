/**
 * LM Studio 0.3.17+ reads local and remote servers from the user's mcp.json.
 * https://lmstudio.ai/docs/app/mcp
 * https://lmstudio.ai/blog/lmstudio-v0.3.17
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PlatformId } from "../../core/types.js";
import { DesktopMcpAdapter, jsonMcpCapabilities } from "../json-mcp.js";

export class LmStudioAdapter extends DesktopMcpAdapter {
  readonly id: PlatformId = "lm-studio";
  readonly name = "LM Studio";
  readonly capabilities = { ...jsonMcpCapabilities(["stdio", "http"]), supportsSkills: true };

  // https://lmstudio.ai/docs/bionic/agent/skills
  protected readonly skillImport = "In LM Studio Bionic, add each exported SKILL.md in Settings → Skills.";
  protected readonly skillRemoval = "Remove any imported skills in LM Studio Bionic → Settings → Skills.";

  protected configPath(): string {
    const current = join(homedir(), ".lmstudio", "mcp.json");
    // Older installations can retain a config in this location.
    // https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/1371
    const legacy = join(homedir(), ".cache", "lm-studio", "mcp.json");
    return existsSync(current) || !existsSync(legacy) ? current : legacy;
  }
}

export const adapter = new LmStudioAdapter();
export default adapter;
