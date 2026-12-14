import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Adapter, InstallContext } from "../adapters/spi.js";
import { parseJsonc } from "../core/jsonc.js";
import { firstSymlinkInPath } from "../core/paths.js";
import { readTomlString } from "../core/toml.js";
import { object } from "./inventory-config.js";

const MAX_BYTES = 2 * 1024 * 1024;

export function within(root: string, path: string) {
  const part = relative(root, path);
  return part !== "" && part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

/** Keep the root chosen by the user, never follow links found below it. */
export class Files {
  constructor(readonly root: string) {}

  label(path: string) {
    if (!within(this.root, path)) throw new Error("Outside scope");
    return relative(this.root, path).split(sep).join("/");
  }

  private checked(path: string) {
    const canonical = resolve(realpathSync.native(this.root), this.label(path));
    if (firstSymlinkInPath(canonical)) throw new Error("Linked path");
    return canonical;
  }

  isFile(path: string) {
    return lstatSync(this.checked(path), { throwIfNoEntry: false })?.isFile() ?? false;
  }

  isDirectory(path: string) {
    return lstatSync(this.checked(path), { throwIfNoEntry: false })?.isDirectory() ?? false;
  }

  names(path: string) {
    if (!lstatSync(this.root, { throwIfNoEntry: false })) return;
    const checked = this.checked(path);
    const stat = lstatSync(checked, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory()) throw new Error("Not a directory");
    const names = readdirSync(checked);
    if (names.length > 2048) throw new Error("Directory too large");
    return names.sort();
  }

  text(path: string) {
    return this.bytes(path)?.toString("utf8");
  }

  bytes(path: string) {
    const checked = this.checked(path);
    const stat = lstatSync(checked, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Unsupported file");
    return readFileSync(checked);
  }

  config(path: string, text = this.text(path)) {
    if (text === undefined) return;
    const ext = extname(path);
    const config = ext === ".toml" ? readTomlString(text)
      : ext === ".yaml" || ext === ".yml" ? parseYaml(text, { logLevel: "silent", maxAliasCount: 0 })
      : parseJsonc(text);
    if (!object(config)) throw new Error("Invalid config");
    return config;
  }
}

/** Native skill roots are not part of the adapter SPI. Avoid dry-running installers
 * to find them: even a dry run can read unrelated files and resolve variables. */
export function skillRoot(adapter: Adapter, ctx: InstallContext): string | undefined {
  if (!adapter.capabilities.supportsSkills) return;
  const project = ctx.scope === "project";
  const root = project ? ctx.projectDir : homedir();
  const agents = join(root, ".agents", "skills");
  const github = join(root, ".github", "skills");
  const standard = join(adapter.getConfigDir(ctx), "skills");
  switch (adapter.id) {
    case "lm-studio": case "claude-desktop":
      return project ? undefined : join(ctx.dataRoot, "exports", adapter.id);
    case "android-studio": return join(root, ".android-studio", "skills");
    case "visual-studio-copilot": case "copilot-cli": return project ? github : join(root, ".copilot", "skills");
    case "vscode-copilot": return project ? github : agents;
    case "jetbrains-copilot": return project ? github : undefined;
    case "codex": return project ? standard : agents;
    case "open-interpreter": return agents;
    case "junie": return join(root, ".junie", "skills");
    case "warp": return project ? agents : undefined;
    case "opencode": case "mimo-code": case "crush":
      return project ? join(root, adapter.id === "mimo-code" ? ".mimocode" : "." + adapter.id, "skills") : standard;
    case "kilo": return join(root, ".kilo", "skills");
    case "cline": return join(root, project ? ".clinerules" : ".cline", "skills");
    case "antigravity": case "antigravity-cli": {
      if (project) return agents;
      const cli = join(root, ".gemini", "antigravity-cli", "skills");
      return lstatSync(cli, { throwIfNoEntry: false }) ? cli : join(root, ".gemini", "skills");
    }
    case "zed": case "codebuff": case "goose": return agents;
    case "amp": return project ? agents : join(root, ".config", "agents", "skills");
    case "pi": return join(root, project ? ".pi" : ".pi/agent", "skills");
    case "hermes": case "openclaw": case "nemoclaw": return project ? undefined : standard;
    case "windsurf": return project ? join(root, ".windsurf", "skills") : standard;
    default: return standard;
  }
}
