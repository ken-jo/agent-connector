import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ManagerEdits } from "../../src/manager/settings.js";
import { Files } from "../../src/manager/inventory-files.js";
import type { Server } from "../../src/manager/types.js";

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));
it.each([
  ["opencode", '{"mcp":{"docs":{/*keep*/"command":["demo"],}}}', '"enabled": false'],
  ["kilo", '{"mcp":{"docs":{"command":["demo"],"enabled":true}}}', '"enabled":false'],
  ["kiro", '{"mcpServers":{"docs":{"command":"demo"}}}', '"disabled": true'],
  ["cline", '{"mcpServers":{"docs":{"command":"demo", "disabled":false}}}', '"disabled":true'],
  ["codex", '[mcp_servers.docs]\ncommand="demo"\nenabled = true # keep\n', "enabled = false # keep"],
  ["goose", "extensions:\n  docs:\n    cmd: demo\n    enabled: true # keep\n", "enabled: false # keep"],
] as const)("toggles only %s's native flag", (host, source, change) => {
  root = mkdtempSync(join(tmpdir(), "ac-settings-"));
  const path = join(root, "config");
  writeFileSync(path, source);
  const row: Server = { host, name:"docs", scope:"user", source:"config", transport:"stdio", managed:false, conflict:false };
  const edits = new ManagerEdits();
  const inverted = host === "kiro" || host === "cline";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  edits.offer(new Files(root), path, host, row, hash(source), inverted ? {disabled:false} : {enabled:true});
  expect(row.edit?.enabled).toBe(true);
  edits.apply(row.edit!.id);
  const result = readFileSync(path, "utf8");
  expect(result).toContain(change);
  if (source.includes("keep")) expect(result).toContain("keep");
  edits.offer(new Files(root), path, host, row, hash(result), inverted ? {disabled:true} : {enabled:false});
  expect(row.edit?.enabled).toBe(false);
  edits.apply(row.edit!.id);
  expect(readFileSync(path, "utf8")).toContain("demo");
});
