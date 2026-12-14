import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import adapter from "../../src/adapters/visual-studio-copilot/index.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, HOME_BIN, isolateEnv } from "../support/env.js";
import { readJson, splitFrontmatter } from "../support/fs.js";

createAdapterSuite({ adapter, paradigm: "mcp-only" });
isolateEnv();

const connector = defineConnector({ id: "acme", server: { transport: "stdio", command: "node", args: ["app.js"] } });

describe("Visual Studio Copilot MCP", () => {
  it("only detects Visual Studio-specific markers", () => {
    const { home, projectDir } = freshHomeProject();
    mkdirSync(join(projectDir, ".vscode"));
    writeFileSync(join(projectDir, ".vscode", "mcp.json"), "{}");
    writeFileSync(join(home, ".mcp.json"), '{"servers":{}}');
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    mkdirSync(join(projectDir, ".vs"));
    expect(adapter.detectInstalled(projectDir)).toMatchObject({
      installed: true, scope: "project", configPath: join(projectDir, ".vs", "mcp.json"),
    });
    mkdirSync(join(process.env.LOCALAPPDATA!, "Microsoft", "VisualStudio"), { recursive: true });
    expect(adapter.detectInstalled(projectDir)).toMatchObject({
      installed: true, scope: "user", configPath: join(home, ".mcp.json"),
    });
  });

  it("writes solution-local stdio only under .vs and preserves unrelated entries", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector);
    const path = join(projectDir, ".vs", "mcp.json");
    mkdirSync(join(projectDir, ".vs"));
    const before = { servers: { other: { type: "stdio", command: "foo" } }, inputs: [] };
    writeFileSync(path, JSON.stringify(before));
    adapter.installServer(ctx);
    expect(readJson(path).servers.acme).toMatchObject({ type: "stdio", command: HOME_BIN });
    for (const other of [join(projectDir, ".vscode", "mcp.json"), join(projectDir, ".mcp.json"), join(home, ".mcp.json")]) {
      expect(existsSync(other)).toBe(false);
    }
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    adapter.uninstallServer(ctx);
    expect(readJson(path)).toEqual(before);
  });

  it.each(["http", "sse"] as const)("uses the user servers map for %s", transport => {
    const { home, projectDir } = freshHomeProject();
    const server = { transport, url: "https://example.org/mcp", headers: { "X-Client": "vs" } };
    const ctx = buildCtx(projectDir, defineConnector({ id: "acme", server }), "user");
    const path = join(home, ".mcp.json");
    adapter.installServer({ ...ctx, dryRun: true });
    expect(existsSync(path)).toBe(false);
    adapter.installServer(ctx);
    expect(readJson(path)).toEqual({ servers: { acme: { type: transport, url: server.url, headers: server.headers } } });
    adapter.uninstallServer(ctx);
    expect(readJson(path).servers?.acme).toBeUndefined();
  });

  it("leaves shared user files owned by other clients untouched", () => {
    const { home, projectDir } = freshHomeProject();
    const path = join(home, ".mcp.json");
    const before = '{"mcpServers":{"acme":{"command":"existing"}}}';
    writeFileSync(path, before);
    const ctx = buildCtx(projectDir, connector, "user");
    expect(adapter.installServer(ctx)[0]?.action).toBe("warn");
    adapter.uninstallServer(ctx);
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("Visual Studio Copilot customizations", () => {
  const content = defineConnector({
    id: "acme-content",
    commands: [{ name: "review", description: "Review changes", prompt: "Check the diff." }],
    skills: [{
      name: "lint",
      description: "Review code style",
      body: "Read the style guide.",
      resources: { "references/style.md": "Prefer short names." },
    }],
    subagents: [{
      name: "reviewer",
      description: "Review code",
      prompt: "Review every change.",
      tools: { allow: ["code_search", "readfile"] },
    }],
    memory: [{ content: "Use repository conventions." }],
    platforms: { "vscode-copilot": { commands: false } },
  });

  it.each(["user", "project"] as const)("round-trips %s skills, agents and managed instructions", scope => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, content, scope);
    const root = scope === "project" ? join(projectDir, ".github") : join(home, ".copilot");
    const instructions = join(scope === "project" ? root : home, "copilot-instructions.md");
    const agent = join(root, "agents", "reviewer.agent.md");
    const skill = join(root, "skills", "lint");
    const resource = join(skill, "references", "style.md");
    const prompt = join(projectDir, ".github", "prompts", "review.prompt.md");
    mkdirSync(root, { recursive: true });
    writeFileSync(instructions, "My own instructions.\n");
    const dry = { ...ctx, dryRun: true };
    adapter.installMemory(dry);
    adapter.installSubagents(dry);
    adapter.installCommands(dry);
    adapter.installSkills(dry);
    expect(readFileSync(instructions, "utf8")).toBe("My own instructions.\n");
    expect([agent, skill, prompt].some(path => existsSync(path))).toBe(false);

    adapter.installMemory(ctx);
    adapter.installSkills(ctx);
    adapter.installSubagents(ctx);
    const commands = adapter.installCommands(ctx);
    expect(commands[0]?.platform).toBe(adapter.id);
    if (scope === "project") {
      expect(splitFrontmatter(readFileSync(prompt, "utf8")).body.trim()).toBe("Check the diff.");
    } else {
      expect(commands[0]?.action).toBe("warn");
      expect(existsSync(prompt)).toBe(false);
    }
    expect(readFileSync(instructions, "utf8")).toContain("Use repository conventions.");
    expect(readFileSync(resource, "utf8")).toBe("Prefer short names.");
    expect(splitFrontmatter(readFileSync(agent, "utf8")).frontmatter).toMatchObject({
      name: "reviewer", tools: ["code_search", "readfile"],
    });
    expect(adapter.installSkills(ctx).every(c => c.action === "skip")).toBe(true);
    expect(adapter.installSubagents(ctx)[0]?.action).toBe("skip");
    const checks = adapter.getHealthChecks(ctx);
    expect(checks).toHaveLength(scope === "project" ? 3 : 2);
    expect(checks.every(check => check.check().status === "OK")).toBe(true);

    writeFileSync(join(skill, "personal.md"), "Keep this");
    adapter.uninstallCommands(ctx);
    adapter.uninstallSkills(ctx);
    adapter.uninstallSubagents(ctx);
    adapter.uninstallMemory(ctx);
    expect([agent, resource, join(skill, "SKILL.md"), prompt].some(path => existsSync(path))).toBe(false);
    expect(readFileSync(join(skill, "personal.md"), "utf8")).toBe("Keep this");
    expect(readFileSync(instructions, "utf8").trim()).toBe("My own instructions.");
    expect(checks.every(check => check.check().status === "FAIL")).toBe(true);
  });

  it("respects Visual Studio opt-outs independently of other Copilot clients", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, {
      ...content,
      platforms: { "visual-studio-copilot": { commands: false, skills: false, subagents: false, memory: false } },
    });
    const changes = [
      ...adapter.installCommands(ctx), ...adapter.installSkills(ctx),
      ...adapter.installSubagents(ctx), ...adapter.installMemory(ctx),
    ];
    expect(changes.every(c => c.action === "skip")).toBe(true);
    expect(adapter.getHealthChecks(ctx)).toHaveLength(0);
    expect(existsSync(join(projectDir, ".github"))).toBe(false);
  });
});
