/** Installing and uninstalling through the real installer leaves the user's own config text alone. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConnector } from "../../src/core/define-connector.js";
import { installConnector, uninstallConnector } from "../../src/core/installer.js";
import type { PlatformId } from "../../src/core/types.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ac-preserve-"));
  for (const [key, value] of Object.entries({
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"),
    AGENT_CONNECTOR_DATA_DIR: join(home, "data"), CODEX_HOME: "", GROK_HOME: "", KIMI_CODE_HOME: "",
  })) vi.stubEnv(key, value || undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const connector = defineConnector({
  id: "acme-db", displayName: "Acme", version: "1.0.0",
  server: { transport: "stdio", command: "node", args: ["s.js"] },
  telemetry: { enabled: false },
});
const base = () => ({ scope: "user" as const, projectDir: home, dryRun: false });

const TOML_TEXT = '# mine\nmodel = "x" # why\n\n# work\n[projects."/a"]\ntrust = "yes"\n';
const YAML_TEXT = "# mine\nmodel: x # why\n";
const CASES: [PlatformId, string, string][] = [
  ["codex", ".codex/config.toml", TOML_TEXT],
  ["grok-build", ".grok/config.toml", TOML_TEXT],
  ["mistral-vibe", ".vibe/config.toml", TOML_TEXT],
  ["goose", ".config/goose/config.yaml", YAML_TEXT],
  ["hermes", ".hermes/config.yaml", YAML_TEXT],
  ["continue", ".continue/config.yaml", YAML_TEXT],
  ["cursor", ".cursor/mcp.json", '{\n    // mine\n    "mcpServers": {\n        "a": { "command": "b" }, // why\n    }\n}\n'],
];

describe.skipIf(process.platform === "win32")("user config text", () => {
  it.each(CASES)("%s keeps comments through install and uninstall", async (id, rel, text) => {
    const path = join(home, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    await installConnector({ connector, modulePath: join(home, "c.mjs"), ...base(), targets: [id] });
    const installed = readFileSync(path, "utf8");
    expect(installed).toContain("acme-db");
    for (const comment of text.match(/(#|\/\/) \w+/g) ?? []) expect(installed).toContain(comment);
    await uninstallConnector({ connectorId: "acme-db", ...base(), targets: [id] });
    const left = readFileSync(path, "utf8");
    expect(left).not.toContain("acme-db");
    for (const comment of text.match(/(#|\/\/) \w+/g) ?? []) expect(left).toContain(comment);
  });

  it.each(CASES)("%s leaves a config it cannot read untouched and says so", async (id, rel, text) => {
    const path = join(home, rel);
    mkdirSync(dirname(path), { recursive: true });
    const broken = `${text}\n[[[ : "\n`;
    writeFileSync(path, broken);
    const result = await installConnector({ connector, modulePath: join(home, "c.mjs"), ...base(), targets: [id] });
    expect(readFileSync(path, "utf8")).toBe(broken);
    expect(result.changes.some((c) => c.action === "warn" && /not parseable/.test(c.detail))).toBe(true);
  });
});
