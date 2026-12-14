import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import adapter, { windowsDesktopConfig } from "../../src/adapters/claude-desktop/index.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, HOME_BIN, isolateEnv } from "../support/env.js";
import { readJson } from "../support/fs.js";

isolateEnv();
createAdapterSuite({ adapter, paradigm: "mcp-only" });

const connector = defineConnector({
  id: "desktop-demo",
  server: { transport: "stdio", command: "node", args: ["server.js"], env: { REGION: "us" } },
});

describe("Claude Desktop user settings", () => {
  it("detects the desktop app independently from Claude Code and preserves existing preferences", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, "user");
    const base = process.platform === "darwin" ? join(home, "Library", "Application Support")
      : process.platform === "win32" ? join(home, "AppData", "Roaming") : join(home, ".config");
    const path = join(base, "Claude", "claude_desktop_config.json");
    writeFileSync(join(home, ".claude.json"), "{}");
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    mkdirSync(dirname(path), { recursive: true });
    expect(adapter.detectInstalled(projectDir)).toMatchObject({ installed: true, configPath: path });
    const initial = { preferences: { locale: "ko" }, mcpServers: { existing: { command: "uv" } } };
    writeFileSync(path, JSON.stringify(initial));
    expect(adapter.installServer(ctx)[0]?.action).toBe("create");
    expect(readJson(path).mcpServers[connector.id]).toMatchObject({
      command: HOME_BIN, args: expect.arrayContaining(["serve", "--", "node", "server.js"]), env: { REGION: "us" },
    });
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("OK");
    expect(adapter.doctor(ctx).some(row => row.status === "warn")).toBe(false);
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    expect(adapter.uninstallServer(ctx)[0]?.action).toBe("remove");
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("FAIL");
    expect(readJson(path)).toEqual(initial);
    expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe("{}");
  });

  it("does not write remote URLs to the stdio-only config", () => {
    const { projectDir } = freshHomeProject();
    const remote = defineConnector({
      id: "remote", server: { transport: "http", url: "https://example.test/mcp" },
    });
    const ctx = buildCtx(projectDir, remote, "user");
    expect(adapter.installServer(ctx)).toMatchObject([{ action: "warn", detail: expect.stringContaining("http") }]);
    expect(existsSync(adapter.getServerConfigPath(ctx))).toBe(false);
  });

  it("never applies a workspace install or uninstall to the user config", () => {
    const { projectDir } = freshHomeProject();
    const user = buildCtx(projectDir, connector, "user");
    const project = buildCtx(projectDir, connector, "project");
    expect(adapter.installServer(project)[0]?.action).toBe("warn");
    expect(existsSync(adapter.getServerConfigPath(user))).toBe(false);
    adapter.installServer(user);
    expect(adapter.backupSettings(project)).toBeNull();
    expect(adapter.uninstallServer(project)[0]?.action).toBe("skip");
    expect(readJson(adapter.getServerConfigPath(user)).mcpServers[connector.id]).toBeDefined();
  });
});

it("uses packaged Windows config files only if present, with current locations first", () => {
  const { home } = freshHomeProject();
  const file = "claude_desktop_config.json";
  const local = join(home, "AppData", "Local");
  const legacy = join(local, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude", file);
  const current = join(local, "Claude-Data", "claude_pzs8sxrjxfjjc", file);
  expect(windowsDesktopConfig()).toBe(join(home, "AppData", "Roaming", "Claude", file));
  for (const path of [legacy, current]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{}");
    expect(windowsDesktopConfig()).toBe(path);
  }
});

describe("Claude Desktop manual skill import", () => {
  const skills = defineConnector({
    id: "friendly",
    skills: [
      { name: "greet", description: "Send greetings", body: "Hello", resources: { "docs/reference.md": "안녕" } },
      { name: "wave", description: "Wave hello", body: "👋" },
    ],
  });

  it("exports one deterministic ZIP per skill with a top-level folder and import instructions", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, skills, "user");
    const dir = join(ctx.dataRoot, "exports", adapter.id, "friendly");
    const path = join(dir, "greet.zip");
    expect(adapter.installSkills({ ...ctx, dryRun: true })[0]?.action).toBe("create");
    expect(existsSync(dir)).toBe(false);
    expect(adapter.installSkills(ctx)).toMatchObject([
      { action: "create", path },
      { action: "create", path: join(dir, "wave.zip") },
      { action: "skip", manualStep: true, detail: expect.stringContaining("Upload plugin") },
    ]);
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("OK");
    const archive = unzipSync(readFileSync(path));
    expect(Object.keys(archive)).toEqual(["greet/SKILL.md", "greet/docs/reference.md"]);
    expect(Buffer.from(archive["greet/SKILL.md"]!).toString()).toContain("name: greet");
    expect(Buffer.from(archive["greet/docs/reference.md"]!).toString()).toBe("안녕");
    expect(adapter.installSkills(ctx).every(change => change.action === "skip")).toBe(true);
    expect(adapter.uninstallSkills({ ...ctx, dryRun: true })[0]?.action).toBe("remove");
    expect(existsSync(path)).toBe(true);
    expect(adapter.uninstallSkills(ctx)).toMatchObject([
      { action: "remove" }, { action: "remove" }, { manualStep: true, detail: expect.stringContaining("removal") },
    ]);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(dir, ".greet.zip.sha256"))).toBe(false);
  });

  it("leaves unrelated and modified ZIPs alone during refresh and removal", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, skills, "user");
    const dir = join(ctx.dataRoot, "exports", adapter.id, "friendly");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "greet.zip");
    writeFileSync(path, "foreign");
    expect(adapter.installSkills(ctx)[0]?.action).toBe("warn");
    const changed = join(dir, "wave.zip");
    writeFileSync(changed, "local edits");
    expect(adapter.installSkills(ctx)[1]?.action).toBe("warn");
    adapter.uninstallSkills(ctx);
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("FAIL");
    expect(readFileSync(changed, "utf8")).toBe("local edits");
    expect(readFileSync(path, "utf8")).toBe("foreign");
  });

  it("honors opt-out and never exports in project scope", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, skills, "project");
    expect(adapter.installSkills(ctx)[0]?.action).toBe("warn");
    const disabled = buildCtx(projectDir, {
      ...skills, platforms: { "claude-desktop": { skills: false } },
    }, "user");
    expect(adapter.installSkills(disabled)[0]?.action).toBe("skip");
    expect(existsSync(join(ctx.dataRoot, "exports"))).toBe(false);
  });
});
