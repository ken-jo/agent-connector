import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import adapter, { androidStudioConfigRoot } from "../../src/adapters/android-studio/index.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, isolateEnv } from "../support/env.js";
import { readJson } from "../support/fs.js";

createAdapterSuite({ adapter, paradigm: "mcp-only" });
isolateEnv();

function remote(transport: "http" | "sse") {
  return defineConnector({
    id: "acme",
    server: { transport, url: "https://example.org/mcp", headers: { "X-Client": "studio" } },
  });
}

function profile(version: string) {
  const dir = join(androidStudioConfigRoot(), "AndroidStudio" + version);
  mkdirSync(dir, { recursive: true });
  return join(dir, "mcp.json");
}

describe("Android Studio content", () => {
  const connector = defineConnector({
    id: "android-helper",
    memory: [{ content: "Use the project Gradle wrapper." }],
    skills: [{
      name: "verify-app",
      description: "Check an app build",
      body: "Run the build checks.",
      resources: { "references/checks.md": "Build and lint" },
    }],
  });

  it.each(["user", "project"] as const)("writes scoped %s skills without touching shared skills or IDE settings", scope => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, scope);
    const root = scope === "project" ? projectDir : home;
    const other = root === home ? projectDir : home;
    const dir = join(root, ".android-studio", "skills", "verify-app");
    const file = join(dir, "SKILL.md");
    const shared = join(root, ".agents", "skills", "verify-app");
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, "SKILL.md"), "another adapter");

    adapter.installSkills({ ...ctx, dryRun: true });
    expect(existsSync(dir)).toBe(false);
    adapter.installSkills(ctx);
    const [check] = adapter.getHealthChecks(ctx);
    expect(check?.check().status).toBe("OK");
    expect(readFileSync(file, "utf8")).toContain("name: verify-app");
    expect(readFileSync(join(dir, "references", "checks.md"), "utf8")).toBe("Build and lint");
    expect(adapter.installSkills(ctx).every(c => c.action === "skip")).toBe(true);
    expect(existsSync(join(other, ".android-studio"))).toBe(false);
    expect(existsSync(androidStudioConfigRoot())).toBe(false);

    writeFileSync(join(dir, "notes.md"), "personal");
    adapter.uninstallSkills(ctx);
    expect(check?.check().status).toBe("FAIL");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(dir, "references", "checks.md"))).toBe(false);
    expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("personal");
    expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe("another adapter");
  });

  it("manages only the connector block in project AGENTS.md", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector);
    const path = join(projectDir, "AGENTS.md");
    writeFileSync(path, "Team conventions\n");
    expect(adapter.installMemory({ ...ctx, scope: "user" })[0]?.action).toBe("warn");
    expect(existsSync(join(home, "AGENTS.md"))).toBe(false);
    adapter.installMemory(ctx);
    expect(readFileSync(path, "utf8")).toContain("Use the project Gradle wrapper.");
    expect(adapter.installMemory(ctx)[0]?.action).toBe("skip");
    adapter.uninstallMemory(ctx);
    expect(readFileSync(path, "utf8").trim()).toBe("Team conventions");
  });

  it("honors per-host opt-outs for skills and memory", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, {
      ...connector, platforms: { "android-studio": { skills: false, memory: false } },
    });
    expect(adapter.installSkills(ctx)[0]?.action).toBe("skip");
    expect(adapter.getHealthChecks(ctx)).toEqual([]);
    expect(adapter.installMemory(ctx)[0]?.action).toBe("skip");
    expect(existsSync(join(projectDir, ".android-studio"))).toBe(false);
    expect(existsSync(join(projectDir, "AGENTS.md"))).toBe(false);
  });

  it("does not map managed skills onto the user's personal directory", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, "managed");
    const dir = join(home, ".android-studio", "skills", "verify-app");
    adapter.installSkills(ctx);
    expect(existsSync(dir)).toBe(false);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    writeFileSync(file, "personal");
    adapter.uninstallSkills(ctx);
    expect(readFileSync(file, "utf8")).toBe("personal");
  });
});

describe("Android Studio MCP", () => {
  it("requires a real versioned profile and never guesses one", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, remote("http"), "user");
    profile("Backup");
    profile("2022.2");
    profile("2025.1");
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    expect(adapter.installServer(ctx)).toMatchObject([{ action: "warn" }]);
    expect(existsSync(adapter.getServerConfigPath(ctx))).toBe(false);
    const preview = profile("Preview2027.1");
    expect(adapter.detectInstalled(projectDir)).toMatchObject({ installed: true, configPath: preview });
    profile("2026.9");
    const newest = profile("2026.10");
    expect(adapter.getServerConfigPath(ctx)).toBe(newest);
  });

  it.each([["http", "httpUrl"], ["sse", "url"]] as const)("registers %s using %s and preserves siblings", (transport, key) => {
    const { projectDir } = freshHomeProject();
    const path = profile("2026.1");
    const before = { mcpServers: { other: { url: "https://example.org/sse" } }, keep: true };
    writeFileSync(path, JSON.stringify(before));
    const ctx = buildCtx(projectDir, remote(transport), "user");
    adapter.installServer({ ...ctx, dryRun: true });
    expect(readJson(path)).toEqual(before);
    adapter.installServer(ctx);
    expect(readJson(path).mcpServers.acme).toEqual({
      [key]: "https://example.org/mcp",
      headers: { "X-Client": "studio" },
    });
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    adapter.uninstallServer(ctx);
    expect(readJson(path)).toEqual(before);
  });

  it("refuses stdio and project operations without touching global settings", () => {
    const { projectDir } = freshHomeProject();
    const path = profile("2026.1");
    const connector = defineConnector({ id: "acme", server: { transport: "stdio", command: "node" } });
    expect(adapter.installServer(buildCtx(projectDir, connector, "user"))[0]?.action).toBe("warn");
    const project = buildCtx(projectDir, remote("http"));
    expect(adapter.installServer(project)[0]?.action).toBe("warn");
    expect(existsSync(path)).toBe(false);
    adapter.installServer({ ...project, scope: "user" });
    adapter.uninstallServer(project);
    expect(readJson(path).mcpServers.acme.httpUrl).toBe("https://example.org/mcp");
  });
});
