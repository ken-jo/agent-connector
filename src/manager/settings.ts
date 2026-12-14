/** A short-lived local edit plan. Only inventory can supply a file or a server name. */
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseTree, type Node, type ParseError } from "jsonc-parser";
import { isScalar, parseDocument } from "yaml";
import type { PlatformId } from "../core/types.js";
import { object, serverEntries } from "./inventory-config.js";
import type { Files } from "./inventory-files.js";
import type { Server } from "./types.js";
import { readTomlString } from "../core/toml.js";
import { parseJsonc } from "../core/jsonc.js";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const invalid = () => new Error("Refresh the scan and review this registration again.");

function jsonField(parent: Node | undefined, key: string) {
  if (parent?.type !== "object") throw invalid();
  const matches = parent.children?.filter(row => row.children?.[0]?.value === key) ?? [];
  if (matches.length > 1) throw invalid();
  return matches[0]?.children?.[1];
}

function patchJson(source: string, section: string, name: string, key: string, value: boolean) {
  const errors: ParseError[] = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  if (errors.length) throw invalid();
  const entry = jsonField(jsonField(tree, section), name);
  if (!entry?.children?.length) throw invalid();
  const old = jsonField(entry, key);
  if (old && old.type !== "boolean") throw invalid();
  const start = old?.offset ?? entry.children[0]!.offset;
  const replacement = old ? String(value) : JSON.stringify(key) + ": " + value + ", ";
  return source.slice(0, start) + replacement + source.slice(start + (old?.length ?? 0));
}

// Only edit explicit server tables. Leave inline and dotted definitions alone.
function patchToml(source: string, name: string, value: boolean) {
  if (!/^[\w-]+$/.test(name)) throw invalid();
  const lines = source.split(/(?<=\n)/);
  const start = lines.findIndex(line => {
    const match = /^\s*\[mcp_servers\.(["']?)([\w-]+)\1\]\s*(?:#.*)?\s*$/.exec(line);
    return match?.[2] === name;
  });
  if (start < 0) throw invalid();
  for (let i = start + 1; i < lines.length && !/^\s*\[/.test(lines[i]!); i++) {
    if (/^\s*enabled\s*=\s*(true|false)\b/.test(lines[i]!)) {
      lines[i] = lines[i]!.replace(/(=\s*)(true|false)/, "$1" + value);
      return lines.join("");
    }
  }
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  lines[start] = lines[start]!.trimEnd() + eol + "enabled = " + value + eol;
  return lines.join("");
}

function patch(source: string, host: PlatformId, name: string, key: string, value: boolean) {
  if (host === "codex") return patchToml(source, name, value);
  if (host === "goose") {
    const doc = parseDocument(source, { logLevel: "silent" });
    const node = doc.getIn(["extensions", name, key], true);
    if (!isScalar(node) || !node.range || node.value !== !value) throw invalid();
    return source.slice(0, node.range[0]) + value + source.slice(node.range[1]);
  }
  return patchJson(source, key === "disabled" ? "mcpServers" : "mcp", name, key, value);
}

function parse(host: PlatformId, source: string) {
  if (host === "codex") return readTomlString(source);
  if (host === "goose") return parseDocument(source, { logLevel: "silent" }).toJS({ maxAliasCount: 0 });
  return parseJsonc(source);
}

function prepare(files: Files, path: string, host: PlatformId, name: string) {
  const raw = files.bytes(path);
  const info = lstatSync(path);
  if (!raw || !info.isFile() || info.nlink !== 1 || !raw.equals(Buffer.from(raw.toString()))) throw invalid();
  const source = raw.toString();
  const config = parse(host, source);
  if (!object(config)) throw invalid();
  const matches = serverEntries(host, config).filter(([label]) => label === name);
  const entry = matches[0]?.[1];
  if (matches.length !== 1 || !object(entry)) throw invalid();
  const key = host === "kiro" || host === "cline" ? "disabled" : "enabled";
  const opposite = key === "enabled" ? "disabled" : "enabled";
  if (Object.hasOwn(entry, opposite) || (Object.hasOwn(entry, key) && typeof entry[key] !== "boolean")) throw invalid();
  const before = entry[key] ?? (key === "enabled");
  const after = !before;
  const next = patch(source, host, name, key, after);
  entry[key] = after;
  if (!isDeepStrictEqual(config, parse(host, next))) throw invalid();
  return { hash: digest(source), next, mode: info.mode & 0o777, enabled: key === "enabled" ? !!before : !before };
}

export class ManagerEdits {
  private readonly actions = new Map<string, () => void>();
  offer(files: Files, path: string, host: PlatformId, server: Server, hash: string, entry: Record<string, unknown>) {
    if (!["kiro", "cline", "opencode", "kilo", "codex", "goose"].includes(host) || server.transport === "unknown") return;
    const inverted = host === "kiro" || host === "cline";
    const flag = entry[inverted ? "disabled" : "enabled"];
    if ((flag !== undefined || host === "goose") && typeof flag !== "boolean") return;
    if (Object.hasOwn(entry, inverted ? "enabled" : "disabled")) return;
    const enabled = inverted ? flag !== true : flag !== false;
    const id = randomUUID();
    server.edit = { id, enabled };
    this.actions.set(id, () => {
      const plan = prepare(files, path, host, server.name);
      if (plan.hash !== hash || plan.enabled !== enabled) throw invalid();
      const tmp = join(dirname(path), ".ac-" + randomUUID() + ".tmp");
      writeFileSync(tmp, plan.next, { flag: "wx", mode: 0o600 });
      try {
        chmodSync(tmp, plan.mode);
        if (digest(files.text(path) ?? "") !== hash) throw invalid();
        renameSync(tmp, path);
      } finally {
        try { unlinkSync(tmp); } catch { /* renamed */ }
      }
    });
  }
  apply(id: unknown) {
    const action = typeof id === "string" && this.actions.get(id);
    if (!action) throw invalid();
    this.actions.clear();
    action();
  }
}
