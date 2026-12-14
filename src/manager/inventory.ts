import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { renderSkillMd } from "../adapters/claude-code/render.js";
import { ADAPTER_REGISTRY } from "../adapters/registry.js";
import type { Adapter, InstallContext } from "../adapters/spi.js";
import { defineConnector } from "../core/define-connector.js";
import { isValidConnectorId } from "../core/ids.js";
import { dataRoot, homeBinPath } from "../core/paths.js";
import { displayName, hookEvents, inspectEntry, object, serverEntries } from "./inventory-config.js";
import { Files, skillRoot, within } from "./inventory-files.js";
import { canInspectServers } from "../adapters/mcp-support.js";
import type { Host, Inventory, Issue, Scope, Server, SurfaceState } from "./types.js";

const marker = defineConnector({ id: "inventory-placeholder", server: { transport: "stdio", command: "unused" } });
const scopeNames = { user: "User", project: "Project" };
const failure = {
  servers: "Unable to read MCP configuration.",
  skills: "Unable to read skills.",
  hooks: "Unable to read hooks.",
};

interface Scan {
  edits?: import("./settings.js").ManagerEdits;
  result: Inventory;
  files: Files;
  state: Files;
  adapter: Adapter;
  key: { host: string; scope: Scope };
  warn: (message: string, advice: string, severity?: Issue["severity"]) => void;
  declaredSkills: Map<string, Set<string>>;
  fingerprints: Map<Server, string>;
}

function servers(scan: Scan, path: string): SurfaceState {
  const { files, adapter, result, key, warn, fingerprints } = scan;
  if (!canInspectServers(adapter.capabilities) || !within(files.root, path)) return "unsupported";
  const text = files.text(path);
  if (text === undefined) return "missing";
  const config = files.config(path, text);
  if (!config) return "missing";
  const revision = scan.edits && createHash("sha256").update(text).digest("hex");
  if (adapter.id === "visual-studio-copilot" && config.mcpServers && !config.servers) return "unknown";
  const entries = serverEntries(adapter.id, config);
  let malformed = false;
  let disabled = false;
  for (const [rawName, value] of entries) {
    const name = displayName(rawName);
    if (!name) { malformed = true; continue; }
    const details = inspectEntry(adapter.id, name, value);
    if (details.transport === "unknown") malformed = true;
    if (details.disabled) disabled = true;
    const data: Server = {
      ...key, name, source: files.label(path), managed: details.managed,
      transport: details.transport, conflict: false,
    };
    if (revision && rawName === name && object(value)) {
      scan.edits?.offer(files, path, adapter.id, data, revision, value);
    }
    result.servers.push(data);
    fingerprints.set(data, details.fingerprint);
  }
  if (malformed) warn("Invalid MCP entry.", "Review server names and transport settings in this host.");
  if (disabled) warn("MCP entry is disabled.", "Check the host's enabled servers if this was unexpected.", "info");
  return malformed ? "error" : "read";
}

/** Known exported files are not proof that a desktop app imported the skill. */
function exportsFor(scan: Scan, root: string): SurfaceState {
  const { state, adapter, result, key, warn } = scan;
  const ids = state.names(root);
  if (!ids) return "missing";
  let exported = false;
  for (const id of ids.filter(isValidConnectorId)) {
    const folder = join(root, id);
    for (const item of state.names(folder) ?? []) {
      const zip = adapter.id === "claude-desktop";
      if (zip && !item.endsWith(".zip")) continue;
      const name = displayName(zip ? item.slice(0, -4) : item);
      if (!name) continue;
      const path = zip ? join(folder, item) : join(folder, item, "SKILL.md");
      const bytes = state.bytes(path);
      if (!bytes) continue;
      const stamp = state.text(join(dirname(path), "." + basename(path) + ".sha256"));
      const managed = stamp === createHash("sha256").update(bytes).digest("hex");
      result.skills.push({ ...key, name, source: state.label(path), managed });
      exported = true;
    }
  }
  if (exported) warn("Skill export requires manual import.", "Check the host's skills screen to confirm import.", "info");
  return "unknown";
}

function skills(scan: Scan, path: string | undefined): SurfaceState {
  const { files, adapter, result, key, declaredSkills } = scan;
  if (!path) {
    if (key.scope === "project" && ["openclaw", "nemoclaw"].includes(adapter.id)) return "unknown";
    return "unsupported";
  }
  if (adapter.id === "lm-studio" || adapter.id === "claude-desktop") return exportsFor(scan, path);
  const dirs = files.names(path);
  if (!dirs) return "missing";
  let error = false;
  for (const dir of dirs) {
    if (dir.startsWith(".")) continue;
    const name = displayName(dir);
    if (!name) { error = true; continue; }
    const file = join(path, dir, "SKILL.md");
    try {
      if (!files.isDirectory(join(path, dir)) || !files.isFile(file)) continue;
      const expected = declaredSkills.get(name);
      const managed = !!expected?.has(files.text(file) ?? "");
      result.skills.push({ ...key, name, source: files.label(file), managed });
    } catch { error = true; }
  }
  if (error) throw new Error("Partial skills");
  return "read";
}

const projectHooks = new Set(["jetbrains-copilot", "vscode-copilot", "amp"]);
const nestedHooks = new Set(["openclaw", "nemoclaw", "omp", "goose"]);
const groupedHooks = new Set(["vscode-copilot", "jetbrains-copilot", "copilot-cli", "grok-build", "kiro", "amazon-q"]);

function hooks(scan: Scan, path: string): SurfaceState {
  const { files, adapter, result, key } = scan;
  if (adapter.paradigm === "mcp-only" || !within(files.root, path) ||
      (projectHooks.has(adapter.id) && key.scope === "user")) return "unsupported";
  const plugin = adapter.paradigm === "ts-plugin";
  const nested = nestedHooks.has(adapter.id);
  let paths: string[];
  if (nested) {
    const position = path.lastIndexOf(marker.id);
    if (position < 0) return "unknown";
    const folder = path.slice(0, position);
    const leaf = path.slice(position + marker.id.length);
    const names = files.names(folder);
    if (!names) return "missing";
    paths = names.filter(name => !name.startsWith(".") && displayName(name) && files.isDirectory(join(folder, name)))
      .map(name => join(folder, name, leaf));
  } else if (plugin || groupedHooks.has(adapter.id)) {
    const dir = dirname(path);
    const names = files.names(dir);
    if (!names) return "missing";
    paths = names.filter(name => plugin ? /\.[mc]?[tj]s$/.test(name) : name.endsWith(".json"))
      .filter(name => displayName(name)).map(name => join(dir, name));
  } else paths = [path];

  let read = false, failed = false, unknownPlugin = false;
  for (const file of paths) {
    try {
      const source = files.label(file);
      if (plugin) {
        // Never import plugin code. A generated bridge is evidence of a module,
        // not verification of the events actually dispatched at runtime.
        const contents = files.text(file);
        if (contents === undefined) continue;
        if (!contents.startsWith("/**\n * AUTO-GENERATED by agent-connector")) {
          unknownPlugin = true;
          continue;
        }
        // The built-in generators emit bridge("Event", payload) calls. Avoid
        // counting actions-only modules, commented handlers or plugin filenames.
        const events = new Set<string>();
        for (const match of contents.matchAll(/^ +(?:const \w+ = )?bridge\("([a-zA-Z0-9._-]{1,96})",/gm)) {
          events.add(match[1]!);
        }
        for (const name of events) result.hooks.push({ ...key, name, source, managed: true });
        read = true;
        continue;
      }
      const config = files.config(file);
      if (!config) continue;
      read = true;
      for (const [name, origins] of hookEvents(config.hooks)) {
        for (const managed of origins) result.hooks.push({ ...key, name, source, managed });
      }
    } catch { failed = true; }
  }
  if (failed) throw new Error("Partial hooks");
  if (unknownPlugin) return "unknown";
  return read ? "read" : "missing";
}

function compare(result: Inventory, fingerprints: Map<Server, string>) {
  const groups = new Map<string, Server[]>();
  for (const row of result.servers) {
    const id = row.scope + "/" + row.name;
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  for (const group of groups.values()) {
    if (new Set(group.map(row => fingerprints.get(row))).size < 2) continue;
    for (const row of group) {
      row.conflict = true;
      result.issues.push({
        host: row.host, scope: row.scope, severity: "warn",
        message: "MCP settings differ between registrations.",
        advice: "Compare the commands, endpoints and enabled state before changing same-name servers.",
      });
    }
  }
}

/** Read only persisted declarations. The CLI's normal connector resolver may
 * evaluate project code, so it must not be called from an inventory scan. */
function skillDeclarations(state: Files, result: Inventory) {
  const skills = new Map<string, Set<string>>();
  const dir = join(state.root, "connectors");
  if (!existsSync(dir)) return skills;
  let failed = false;
  let ids: string[] = [];
  try { ids = state.names(dir) ?? []; }
  catch { failed = true; }
  for (const id of ids.filter(isValidConnectorId)) {
    try {
      const meta = state.config(join(dir, id, "connector.json"));
      if (!meta || meta.id !== id || !Array.isArray(meta.skills)) continue;
      for (const skill of meta.skills) {
        if (!object(skill) || typeof skill.name !== "string" || typeof skill.body !== "string" || typeof skill.description !== "string") continue;
        const expected = skills.get(skill.name) ?? new Set<string>();
        expected.add(renderSkillMd({ ...skill, name: skill.name, body: skill.body, description: skill.description }));
        skills.set(skill.name, expected);
      }
    } catch { failed = true; }
  }
  if (failed) {
    result.issues.push({ host: "agent-connector", scope: "user", severity: "warn",
      message: "Unable to read connector metadata.", advice: "Skill ownership may be unknown. Check the local registry." });
  }
  return skills;
}

export async function inventory(options: { project?: string; exclude?: string[]; edits?: Scan["edits"] } = {}): Promise<Inventory> {
  const result: Inventory = { at: Date.now(), hosts: [], servers: [], skills: [], hooks: [], issues: [] };
  const state = new Files(dataRoot());
  const declaredSkills = skillDeclarations(state, result);
  const fingerprints = new Map<Server, string>();
  const exclude = new Set(options.exclude);
  const selected = options.project ? resolve(options.project) : undefined;
  const scopes: Scope[] = selected ? ["user", "project"] : ["user"];
  const adapters = await Promise.all(ADAPTER_REGISTRY.filter(f => !exclude.has(f.id)).map(async factory => {
    try { return await factory.load(); }
    catch {
      result.issues.push({ host: factory.id, scope: "user", severity: "error",
        message: "Unable to inspect host.", advice: "Check the adapter installation." });
    }
  }));
  for (const adapter of adapters) {
    if (!adapter) continue;
    for (const scope of scopes) {
      const user = scope === "user";
      const key = { host: adapter.id, scope };
      const warn = (message: string, advice: string, severity: Issue["severity"] = "warn") => {
        result.issues.push({ ...key, severity, message, advice });
      };
      try {
        // Avoid detectors that prefer whichever of two scopes they find first.
        // User scans never fall back to cwd. Project scans require project evidence.
        const projectDir = user ? join(state.root, ".no-project") : selected!;
        const files = new Files(user ? homedir() : projectDir);
        const ctx: InstallContext = { connector: marker, dryRun: true, scope, projectDir,
          dataRoot: state.root, homeBinPath: homeBinPath() };
        const mcp = adapter.getServerConfigPath(ctx);
        const hook = adapter.getHookConfigPath(ctx);
        const skill = skillRoot(adapter, ctx);
        const detected = adapter.detectInstalled(projectDir);
        const marked = user && detected.installed && detected.scope === "user";
        if (adapter.id === "nemoclaw" && !detected.installed) continue;
        if (adapter.id === "openclaw" && user && !marked) continue;
        if (adapter.id === "openclaw" && !user && existsSync(join(homedir(), ".nemoclaw"))) continue;
        if (adapter.id === "jetbrains-copilot" && user) continue;
        const native = within(files.root, mcp) && existsSync(mcp);
        const directory = adapter.getConfigDir(ctx);
        const uniqueSkill = skill && within(files.root, skill) && !/^(\.agents|\.github|\.copilot)\/skills$/.test(files.label(skill));
        const hookFolder = nestedHooks.has(adapter.id) ? hook.slice(0, hook.lastIndexOf(marker.id))
          : groupedHooks.has(adapter.id) || adapter.paradigm === "ts-plugin" ? dirname(hook) : hook;
        const linkedSkills = !user && skill && result.hosts.some(h => h.id === adapter.id && h.scope === "user")
          && within(files.root, skill) && existsSync(skill);
        const found = linkedSkills || (uniqueSkill && existsSync(skill)) ||
          (within(files.root, hookFolder) && existsSync(hookFolder)) ||
          (!user && within(files.root, directory) && ![".github", ".agents"].includes(files.label(directory)) && existsSync(directory));
        if (!marked && !native && !found) continue;
        const row: Host = {
          id: adapter.id, scope, name: adapter.name,
          evidence: native ? files.label(mcp) : scopeNames[scope] + " configuration marker",
          surfaces: { servers: "unknown", hooks: "unknown", skills: "unknown" },
        };
        const scan: Scan = { edits: options.edits, adapter, files, state, result, key, warn, declaredSkills, fingerprints };
        const read = (surface: keyof Host["surfaces"], run: () => SurfaceState) => {
          try { row.surfaces[surface] = run(); }
          catch {
            row.surfaces[surface] = "error";
            warn(failure[surface], "Check file format, permissions, size and symbolic links, then refresh.", "error");
          }
        };
        read("servers", () => servers(scan, mcp));
        read("skills", () => skills(scan, skill));
        read("hooks", () => hooks(scan, hook));
        result.hosts.push(row);
      } catch {
        warn("Unable to inspect host.", "Check the selected scope and host configuration.", "error");
      }
    }
  }
  compare(result, fingerprints);
  return result;
}
