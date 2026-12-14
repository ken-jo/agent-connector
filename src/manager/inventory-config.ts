/** Decode native configuration as data. Never invoke a host, project module or command. */
import { createHash } from "node:crypto";
import { isValidConnectorId } from "../core/ids.js";
import { homeBinPath } from "../core/paths.js";
import { isHomeBinHookCommand } from "../core/spawn.js";
import type { PlatformId } from "../core/types.js";

type Config = Record<string, unknown>;
export function object(value: unknown): value is Config {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only names, not arbitrary settings, can cross the snapshot boundary. */
export function displayName(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[\p{L}\p{N}@_.+ -][\p{L}\p{N}@_.+ /-]{0,95}$/u.test(value)) return;
  if (value.startsWith("/") || value.includes("..") || value.includes("//")) return;
  return value.trim() || undefined;
}

function serverMap(id: PlatformId, config: Config): unknown {
  switch (id) {
    case "codex": case "open-interpreter": case "grok-build": case "hermes": case "mistral-vibe":
      return config.mcp_servers;
    case "opencode": case "mimo-code": case "kilo": case "kilo-cli": case "crush":
      return config.mcp;
    case "vscode-copilot": case "visual-studio-copilot": case "mux":
      return config.servers;
    case "openclaw": case "nemoclaw": case "grok-cli":
      if (config.mcp === undefined) return;
      if (!object(config.mcp)) throw new Error("Invalid MCP section");
      return config.mcp.servers;
    case "amp": return config["amp.mcpServers"];
    case "zed": return config.context_servers;
    case "goose": return config.extensions;
    default: return config.mcpServers;
  }
}

export function serverEntries(id: PlatformId, config: Config): [unknown, unknown][] {
  const map = serverMap(id, config);
  if (map === undefined) return [];
  if (id === "grok-cli" || id === "continue" || id === "mistral-vibe") {
    if (!Array.isArray(map)) throw new Error("Invalid MCP list");
    return map.map(row => [object(row) && (id === "grok-cli" ? row.id : row.name), row]);
  }
  if (!object(map)) throw new Error("Invalid MCP map");
  return Object.entries(map).filter(([, entry]) => {
    // Goose also keeps built-in extensions and their settings under this key.
    return !(id === "goose" && object(entry) && entry.type === "builtin");
  });
}

const text = (value: unknown) => typeof value === "string" && value.trim() !== "" ? value : undefined;

/** Internal comparison only. Do not include env, headers, or any digest in output. */
export function inspectEntry(id: PlatformId, name: string, raw: unknown) {
  const entry = object(raw) ? raw : {};
  const disabled = entry.disabled === true || entry.enabled === false;
  const cmd = id === "mux" ? raw : entry.command ?? entry.cmd;
  const command = Array.isArray(cmd) ? text(cmd[0]) : text(cmd);
  const args = Array.isArray(cmd) ? cmd.slice(1) : Array.isArray(entry.args) ? entry.args : [];
  const endpoint = text(entry.httpUrl) ?? text(entry.url) ?? text(entry.uri) ?? text(entry.serverUrl);
  const kind = entry.transport ?? entry.type;
  const transport = command ? "stdio" : !endpoint ? "unknown"
    : kind === "sse" || (kind == null && !entry.httpUrl && ["gemini-cli", "qwen-code", "android-studio"].includes(id))
      ? "sse" : kind === "ws" ? "ws" : "http";
  const bin = homeBinPath();
  const wrapped = command === bin && args[0] === "serve" && args[1] === "--connector" && args[2] === name;
  const managed = isValidConnectorId(name) && (wrapped ||
    (id === "mux" && command?.startsWith((/\s/.test(bin) ? '"' + bin + '"' : bin) + " serve --connector " + name + " ") === true));
  // Drop the per-host wrapper arguments before comparing installations.
  const start = wrapped ? args.indexOf("--") + 1 : 0;
  const target = start ? args.slice(start) : [command ?? endpoint, ...args];
  const fingerprint = createHash("sha256").update(JSON.stringify([transport, disabled, target])).digest("hex");
  return { managed, transport, disabled, fingerprint };
}

/** Return each event once per origin. Nested groups and flat command arrays coexist. */
export function hookEvents(hooks: unknown) {
  const events = new Map<string, Set<boolean>>();
  function record(event: unknown, entry: unknown) {
    const name = displayName(event);
    if (!name || !object(entry)) throw new Error("Invalid hook");
    const command = text(entry.command) ?? text(entry.bash) ?? text(entry.powershell);
    const connector = command?.match(/--connector ([a-z0-9-]+)(?:\s|$)/)?.[1];
    const managed = !!connector && isHomeBinHookCommand(command, homeBinPath(), connector);
    const origins = events.get(name) ?? new Set<boolean>();
    events.set(name, origins.add(managed));
  }
  if (Array.isArray(hooks)) {
    // Kimi uses [[hooks]] in TOML.
    for (const entry of hooks) record(object(entry) && entry.event, entry);
  } else if (object(hooks)) {
    for (const [event, entries] of Object.entries(hooks)) {
      if (!Array.isArray(entries)) throw new Error("Invalid hooks");
      for (const entry of entries) {
        if (object(entry) && Array.isArray(entry.hooks)) {
          for (const handler of entry.hooks) record(event, handler);
        } else record(event, entry);
      }
    }
  } else if (hooks !== undefined) throw new Error("Invalid hooks");
  return events;
}
