import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import adapter from "../../src/adapters/qoder-cli/index.js";
import { ALL_EVENTS, defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, HOME_BIN, isolateEnv } from "../support/env.js";
import { readJson, splitFrontmatter } from "../support/fs.js";

createAdapterSuite({ adapter, paradigm: "json-stdio" });

describe("Qoder CLI MCP", () => {
  isolateEnv(["AC_QODER_HOST"]);

  it("wraps stdio under user settings without claiming a generic project .mcp.json", () => {
    const { home, projectDir } = freshHomeProject();
    writeFileSync(join(projectDir, ".mcp.json"), "{}");
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      server: { transport: "stdio", command: "node", args: ["server.js"] },
    }), "user");
    const path = join(home, ".qoder", "settings.json");
    adapter.installServer({ ...ctx, dryRun: true });
    expect(existsSync(path)).toBe(false);
    adapter.installServer(ctx);
    expect(adapter.detectInstalled(projectDir)).toMatchObject({
      installed: true, scope: "user", configPath: path,
    });
    expect(readJson(path).mcpServers.example).toMatchObject({
      command: HOME_BIN,
      args: expect.arrayContaining(["serve", "--host", "qoder-cli", "--", "node", "server.js"]),
    });
  });

  it("warns on a WebSocket URL because Qoder expects a TCP object", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      server: { transport: "ws", url: "ws://example.org/mcp" },
    }));
    expect(adapter.installServer(ctx)).toMatchObject([{ action: "warn", detail: expect.stringContaining("ws") }]);
    expect(existsSync(adapter.getServerConfigPath(ctx))).toBe(false);
  });

  it.each(["http", "sse"] as const)("merges %s without changing project approvals or local overrides", transport => {
    const { projectDir } = freshHomeProject();
    process.env.AC_QODER_HOST = "example.org";
    const dir = join(projectDir, ".qoder");
    const path = join(dir, "settings.json");
    mkdirSync(dir);
    const before = { mcp: { lazyLoad: false }, mcpServers: { existing: { command: "other" } } };
    writeFileSync(path, JSON.stringify(before));
    expect(adapter.detectInstalled(projectDir)).toMatchObject({ scope: "project", configPath: path });
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      server: { transport, url: "https://${env:AC_QODER_HOST}/mcp", headers: { Accept: "*/*" } },
    }));
    adapter.installServer(ctx);
    expect(readJson(path)).toEqual({
      ...before,
      mcpServers: {
        ...before.mcpServers,
        example: { type: transport, url: "https://example.org/mcp", headers: { Accept: "*/*" } },
      },
    });
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    adapter.uninstallServer(ctx);
    expect(readJson(path)).toEqual(before);
    expect(existsSync(join(dir, "settings.local.json"))).toBe(false);
    expect(existsSync(join(projectDir, ".mcp.json"))).toBe(false);
  });
});

describe("Qoder lifecycle and status line", () => {
  isolateEnv();

  it("installs all canonical and native events alongside MCP, retaining unrelated hooks on removal", () => {
    const { home, projectDir } = freshHomeProject();
    const connector = defineConnector({
      id: "example",
      server: { transport: "stdio", command: "node" },
      hooks: Object.fromEntries(ALL_EVENTS.map(event => [event, { matcher: "^Read$", handler: () => ({}) }])),
      platforms: { "qoder-cli": { nativeHooks: { QueryEnd: { matcher: "end_turn", handler: () => ({}) } } } },
      statusline: { render: () => "ready" },
    });
    const ctx = buildCtx(projectDir, connector, "user");
    const path = join(home, ".qoder", "settings.json");
    adapter.installServer(ctx);
    const initial = readJson(path);
    expect(adapter.installHooks({ ...ctx, dryRun: true })).toHaveLength(14);
    expect(readJson(path)).toEqual(initial);
    adapter.installHooks(ctx);
    adapter.installStatusline(ctx);
    expect(adapter.installHooks(ctx).every(change => change.action === "skip")).toBe(true);
    expect(adapter.installStatusline(ctx)[0]?.action).toBe("skip");
    const config = readJson(path);
    expect(Object.keys(config.hooks).sort()).toEqual([...ALL_EVENTS, "QueryEnd"].sort());
    expect(config.hooks.QueryEnd[0].matcher).toBe("end_turn");
    expect(config.hooks.PreToolUse[0].matcher).toBe("^Read$");
    expect(config.hooks.Stop[0]).not.toHaveProperty("matcher");
    expect(config.hooks.PreToolUse[0].hooks[0].command).toContain(" hook qoder-cli PreToolUse --connector example");
    expect(config.statusLine).toEqual({
      type: "command", command: expect.stringContaining(" statusline qoder-cli --connector example"),
    });
    expect(adapter.doctor(ctx).every(check => check.status === "pass")).toBe(true);
    const sibling = { type: "http", url: "https://example.org/hook" };
    config.hooks.PreToolUse[0].hooks.push(sibling);
    writeFileSync(path, JSON.stringify(config));
    adapter.uninstallHooks(ctx);
    expect(adapter.doctor(ctx).some(check => check.status === "fail")).toBe(true);
    adapter.uninstallStatusline(ctx);
    expect(readJson(path)).toEqual({ ...initial, hooks: { PreToolUse: [{ matcher: "^Read$", hooks: [sibling] }] } });
  });

  it("preserves malformed files and user-defined status lines", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      hooks: { Stop: { handler: () => ({}) } },
      statusline: { render: () => "hello" },
    }));
    mkdirSync(join(projectDir, ".qoder"));
    const path = adapter.getServerConfigPath(ctx);
    writeFileSync(path, "broken");
    expect(adapter.installHooks(ctx)[0]?.action).toBe("warn");
    expect(adapter.installStatusline(ctx)[0]?.action).toBe("warn");
    expect(readFileSync(path, "utf8")).toBe("broken");
    const initial = { statusLine: { type: "command", command: "my-custom-status" } };
    writeFileSync(path, JSON.stringify(initial));
    expect(adapter.installStatusline(ctx)[0]?.action).toBe("warn");
    adapter.uninstallStatusline(ctx);
    expect(readJson(path)).toEqual(initial);
  });

  it("normalizes tool and status inputs while keeping host identity and native responses", () => {
    const raw = { session_id: "session", cwd: "/work", tool_name: "Read", tool_input: { path: "a" } };
    expect(adapter.parseEvent("PreToolUse", raw)).toMatchObject({
      hostPlatform: "qoder-cli", sessionId: "session", projectDir: "/work", toolName: "Read", toolInput: { path: "a" },
    });
    expect(adapter.parseEvent("PostCompact", { trigger: "manual" })).toMatchObject({ trigger: "manual" });
    expect(adapter.parseStatusInput({ ...raw, model: "coding" })).toMatchObject({
      host: "qoder-cli", sessionId: "session", cwd: "/work", model: { id: "coding" },
    });
    expect(adapter.formatStatusOutput("ok")).toEqual({ exitCode: 0, stdout: "ok" });
    expect(JSON.parse(adapter.formatReply("PreToolUse", { decision: "deny" }).stdout!))
      .toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.parse(adapter.formatReply("PermissionRequest", { decision: "deny" }).stdout!))
      .toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });
    expect(adapter.formatReply("PermissionRequest", {})).toEqual({ exitCode: 0 });
    expect(JSON.parse(adapter.formatReply("PostToolUse", { decision: "modify", updatedOutput: "" }).stdout!))
      .toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: "" } });
    expect(adapter.formatReply("PostCompact", { decision: "deny" })).toEqual({ exitCode: 0 });
  });
});

describe("Qoder content", () => {
  isolateEnv();

  it.each(["user", "project"] as const)("installs and removes %s commands, skills, agents and memory", scope => {
    const { home, projectDir } = freshHomeProject();
    const connector = defineConnector({
      id: "example",
      commands: [{ name: "summarize", prompt: "Summarize this." }],
      subagents: [{
        name: "review", description: "Review changes", prompt: "Review.",
        tools: { allow: ["Read", "Grep"], deny: ["Edit"] }, model: "inherit",
      }],
      skills: [{ name: "help", description: "Help", body: "Help.", resources: { "ref.md": "details" } }],
      memory: [{ content: "Remember this." }],
    });
    const ctx = buildCtx(projectDir, connector, scope);
    const root = join(scope === "user" ? home : projectDir, ".qoder");
    const memory = join(scope === "user" ? root : projectDir, "AGENTS.md");
    const command = join(root, "commands", "summarize.md");
    const agent = join(root, "agents", "review.md");
    const skill = join(root, "skills", "help", "SKILL.md");
    const resource = join(root, "skills", "help", "ref.md");
    mkdirSync(root);
    writeFileSync(memory, "Existing instructions.\n");
    adapter.installCommands(ctx);
    adapter.installSkills(ctx);
    adapter.installSubagents(ctx);
    adapter.installMemory(ctx);
    expect(splitFrontmatter(readFileSync(command, "utf8")).frontmatter.description).toBe("summarize");
    expect(splitFrontmatter(readFileSync(agent, "utf8")).frontmatter).toMatchObject({
      name: "review", tools: ["Read", "Grep"], disallowedTools: ["Edit"], model: "inherit",
    });
    expect(readFileSync(skill, "utf8")).toContain("Help.");
    expect(readFileSync(resource, "utf8")).toBe("details");
    expect(readFileSync(memory, "utf8")).toContain("Remember this.");
    expect(adapter.installCommands(ctx)[0]?.action).toBe("skip");
    writeFileSync(command, "edited");
    expect(adapter.uninstallCommands(ctx)[0]?.action).toBe("warn");
    adapter.uninstallSkills(ctx);
    adapter.uninstallSubagents(ctx);
    adapter.uninstallMemory(ctx);
    expect(readFileSync(command, "utf8")).toBe("edited");
    for (const path of [agent, skill, resource]) expect(existsSync(path)).toBe(false);
    expect(readFileSync(memory, "utf8").trim()).toBe("Existing instructions.");
  });
});
