import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADAPTER_REGISTRY } from "../../src/adapters/registry.js";
import { renderSkillMd } from "../../src/adapters/claude-code/render.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { homeBinPath } from "../../src/core/paths.js";
import { inventory } from "../../src/manager/inventory.js";
import { buildCtx, freshHomeProject, isolateEnv } from "../support/env.js";

function write(path: string, entry: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof entry === "string" ? entry : JSON.stringify(entry));
}

describe("local manager inventory", () => {
  let home: string, project: string;
  const overrides = ["OPENCLAW_CONFIG_PATH", "OPENCLAW_STATE_DIR", "GROK_HOME", "CODEX_HOME",
    "INTERPRETER_HOME", "KIMI_SHARE_DIR", "KIMI_CODE_HOME", "PI_CODING_AGENT_DIR", "OPENHANDS_PERSISTENCE_DIR"];
  isolateEnv(overrides);
  beforeEach(() => {
    for (const key of overrides) delete process.env[key];
    ({ home, projectDir: project } = freshHomeProject("ac-inventory-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("limits scope, excludes requested hosts and does not load project code or expose settings", async () => {
    const proof = join(project, "executed");
    const moduleCode = 'import fs from "node:fs"; fs.writeFileSync(' + JSON.stringify(proof) + ', "bad")';
    write(join(project, "agent-connector.config.mjs"), moduleCode);
    write(join(project, ".opencode/plugin/unsafe.js"), moduleCode);
    write(join(project, ".cursor/mcp.json"), { mcpServers: { docs: { command: "project-private" } } });
    write(join(home, ".cursor/mcp.json"), { mcpServers: { docs: {
      command: "user-private", args: ["arg-private"], env: { KEY: "env-private" },
    } } });
    write(join(home, ".vscode/mcp.json"), { servers: { docs: {
      url: "https://demo.invalid/private", headers: { test: "header-private" },
    } } });
    write(join(home, ".cursor/hooks.json"), { hooks: { afterEdit: [{ command: "host-private" }] } });
    write(join(home, ".cursor/skills/demo/SKILL.md"), "skill-private");
    expect((await inventory()).hosts.every(h => h.scope === "user")).toBe(true);
    const snapshot = await inventory({ project });
    expect(snapshot.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ host: "cursor", scope: "project", conflict: false, managed: false }),
      expect.objectContaining({ host: "cursor", scope: "user", conflict: true, transport: "stdio" }),
      expect.objectContaining({ host: "vscode-copilot", scope: "user", conflict: true, transport: "http" }),
    ]));
    expect(snapshot.hooks).toContainEqual(expect.objectContaining({ host: "cursor", name: "afterEdit", managed: false }));
    expect(snapshot.skills).toContainEqual(expect.objectContaining({ name: "demo", managed: false }));
    expect(snapshot.hosts.find(h => h.id === "opencode")?.surfaces.hooks).toBe("unknown");
    expect(JSON.stringify(snapshot)).not.toMatch(/private|demo\.invalid|KEY/);
    expect(existsSync(proof)).toBe(false);
    const filtered = await inventory({ project, exclude: ["cursor"] });
    expect(filtered.hosts.some(h => h.id === "cursor")).toBe(false);
    expect(filtered.servers.some(s => s.conflict)).toBe(false);
    expect(readFileSync(join(home, ".cursor/skills/demo/SKILL.md"), "utf8")).toBe("skill-private");
  });

  it("recognizes registered wrappers, matching skills and hook groups from both origins", async () => {
    const bin = homeBinPath();
    const skill = { name: "test", description: "Sample", body: "Do it" };
    write(join(home, ".agent-connector/connectors/broken/connector.json"), "{bad}");
    write(join(home, ".agent-connector/connectors/demo/connector.json"), { id: "demo", skills: [skill] });
    write(join(home, ".claude/skills/test/SKILL.md"), renderSkillMd(skill));
    write(join(home, ".claude.json"), { mcpServers: { demo: {
      command: bin, args: ["serve", "--connector", "demo", "--host", "claude-code", "--", "node", "app"],
    } } });
    write(join(home, ".claude/settings.json"), { hooks: { PreToolUse: [{ hooks: [
      { command: '"' + bin + '" hook claude-code PreToolUse --connector demo' },
      { command: "external" },
    ] }] } });
    write(join(home, ".cursor/mcp.json"), { mcpServers: { demo: { command: "node", args: ["app"] } } });
    write(join(home, ".cursor/skills/test/SKILL.md"), "edited");
    const result = await inventory();
    expect(result.issues).toContainEqual(expect.objectContaining({ message: "Unable to read connector metadata." }));
    expect(result.servers).toContainEqual(expect.objectContaining({ managed: true, host: "claude-code" }));
    expect(result.servers.every(item => !item.conflict)).toBe(true);
    expect(result.hooks.map(row => row.managed).sort()).toEqual([false, true]);
    expect(result.skills).toContainEqual(expect.objectContaining({ name: "test", host: "claude-code", managed: true }));
    expect(result.skills).toContainEqual(expect.objectContaining({ name: "test", host: "cursor", managed: false }));
  });

  it("isolates malformed files, reports disabled entries and distinguishes unsupported from missing", async () => {
    write(join(home, ".cursor/mcp.json"), "{bad-private}");
    write(join(home, ".cursor/hooks.json"), { hooks: { beforeRead: [{ command: "test" }] } });
    write(join(home, ".pi/agent/skills/sample/SKILL.md"), "sample");
    write(join(home, ".vscode/mcp.json"), { servers: { "bad": {}, other: { command: "ok", disabled: true } } });
    const result = await inventory();
    expect(result.hosts.find(h => h.id === "cursor")?.surfaces).toEqual({ servers: "error", hooks: "read", skills: "missing" });
    expect(result.hosts.find(h => h.id === "pi")?.surfaces.servers).toBe("unsupported");
    expect(result.hosts.find(h => h.id === "vscode-copilot")?.surfaces.hooks).toBe("unsupported");
    expect(result.issues.map(r => r.message)).toEqual(expect.arrayContaining([
      "Unable to read MCP configuration.", "Invalid MCP entry.", "MCP entry is disabled.",
    ]));
    expect(JSON.stringify(result)).not.toContain("bad-private");
  });

  it.runIf(process.platform !== "win32")("skips linked configs and preserves the other scope", async () => {
    write(join(home, ".cursor/mcp.json"), { mcpServers: { external: { command: "node" } } });
    symlinkSync(join(home, ".cursor"), join(project, ".cursor"));
    const result = await inventory({ project });
    expect(result.servers).toHaveLength(1);
    expect(result.servers[0]?.scope).toBe("user");
    expect(result.hosts.find(h => h.id === "cursor" && h.scope === "project")?.surfaces.servers).toBe("error");
  });

  it("reads YAML, TOML and JSONC array, nested, object and string registrations", async () => {
    const goose = process.platform === "win32"
      ? join(home, "AppData/Roaming/Block/goose/config/config.yaml")
      : join(home, ".config/goose/config.yaml");
    write(goose, "extensions:\n  builtin:\n    type: builtin\n  demo:\n    type: streamable_http\n    uri: https://example.invalid\n");
    write(join(home, ".continue/config.yaml"), "mcpServers:\n  - name: docs\n    command: node\n");
    write(join(home, ".codex/config.toml"), '[mcp_servers.alpha]\ncommand = "node"\n');
    write(join(home, ".vibe/config.toml"), '[[mcp_servers]]\nname = "beta"\ncommand = "node"\n');
    write(join(home, ".xum/mcp.jsonc"), '{// test\n"servers":{"gamma":"node demo",},}');
    write(join(home, ".openclaw/openclaw.json"), { mcp: { servers: { delta: { command: "node" } } } });
    write(join(home, ".grok/user-settings.json"), { mcp: { servers: [{ id: "epsilon", url: "https://example.invalid" }] } });
    write(join(home, ".config/amp/settings.json"), { "amp.mcpServers": { zeta: { command: "node" } } });
    const result = await inventory();
    expect(result.servers.map(s => s.name).sort()).toEqual(["alpha", "beta", "delta", "demo", "docs", "epsilon", "gamma", "zeta"]);
    expect(result.servers.find(s => s.name === "demo")?.transport).toBe("http");
    expect(result.issues).toEqual([]);
  });

  it("distinguishes exported skills from confirmed imports and reads generated plugin events", async () => {
    const connector = defineConnector({ id: "desktop-export",
      skills: [{ name: "sample", description: "Sample", body: "Hello" }],
      hooks: { PreToolUse: { handler() {} } },
    });
    const ctx = buildCtx(project, connector, {
      scope: "user", dataRoot: join(home, ".agent-connector"), homeBinPath: homeBinPath(),
    });
    for (const id of ["claude-desktop", "lm-studio", "opencode"]) {
      const adapter = await ADAPTER_REGISTRY.find(f => f.id === id)!.load();
      write(adapter.getServerConfigPath(ctx), {});
      if (id === "opencode") adapter.installHooks(ctx);
      else adapter.installSkills(ctx);
    }
    const result = await inventory();
    expect(result.hooks).toContainEqual(expect.objectContaining({ host: "opencode", name: "PreToolUse", managed: true }));
    for (const host of ["claude-desktop", "lm-studio"]) {
      expect(result.skills).toContainEqual(expect.objectContaining({ host, name: "sample", managed: true }));
      expect(result.hosts.find(h => h.id === host)?.surfaces.skills).toBe("unknown");
      expect(result.issues).toContainEqual(expect.objectContaining({ host, message: "Skill export requires manual import." }));
    }
    write(join(ctx.dataRoot, "exports/claude-desktop/desktop-export/sample.zip"), "edited");
    expect((await inventory()).skills.find(s => s.host === "claude-desktop")?.managed).toBe(false);
  });

  it("checks the registry's own installed MCP dialects in an isolated home", async () => {
    // Respective adapters can share a physical file. Inspect each immediately after its write.
    const connector = defineConnector({ id: "fixture", server: { transport: "stdio", command: "node" } });
    const android = defineConnector({ id: "fixture", server: { transport: "http", url: "https://test.invalid/mcp" } });
    const config = process.platform === "darwin" ? join(home, "Library", "Application Support")
      : process.platform === "win32" ? process.env.APPDATA! : join(home, ".config");
    mkdirSync(join(config, "Google/AndroidStudio2026.1"), { recursive: true });
    for (const factory of ADAPTER_REGISTRY) {
      if (["pi", "jetbrains-copilot"].includes(factory.id)) continue;
      if (factory.id === "nemoclaw") mkdirSync(join(home, ".nemoclaw"));
      if (factory.id === "openclaw") rmSync(join(home, ".nemoclaw"), { recursive: true, force: true });
      const adapter = await factory.load();
      const ctx = buildCtx(project, factory.id === "android-studio" ? android : connector, {
        scope: "user", homeBinPath: homeBinPath(),
      });
      expect(adapter.getServerConfigPath(ctx).startsWith(home), factory.id).toBe(true);
      adapter.installServer(ctx);
      const result = await inventory({ exclude: ADAPTER_REGISTRY.map(f => f.id).filter(id => id !== factory.id) });
      expect(result.servers, factory.id).toContainEqual(expect.objectContaining({
        host: factory.id, name: "fixture", scope: "user", transport: factory.id === "android-studio" ? "http" : "stdio",
      }));
    }
  });
});
