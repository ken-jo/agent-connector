import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import adapter from "../../src/adapters/auggie/index.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, isolateEnv } from "../support/env.js";
import { readJson, splitFrontmatter } from "../support/fs.js";

createAdapterSuite({ adapter, paradigm: "json-stdio" });

describe("Auggie CLI MCP", () => {
  isolateEnv(["AC_AUGGIE_TOKEN"]);

  it("merges project settings, keeps executable and args separate and leaves native env tokens", () => {
    const { home, projectDir } = freshHomeProject();
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    const dir = join(projectDir, ".augment");
    mkdirSync(dir);
    const path = join(dir, "settings.json");
    const before = { theme: "dark", mcpServers: { other: { command: "other" } } };
    writeFileSync(path, JSON.stringify(before));
    expect(adapter.detectInstalled(projectDir)).toMatchObject({
      installed: true, scope: "project", configPath: path,
    });
    process.env.AC_AUGGIE_TOKEN = "must-not-be-baked";
    const connector = defineConnector({
      id: "example",
      telemetry: { enabled: false },
      server: {
        transport: "stdio",
        command: "/opt/My Tools/node",
        args: ["${env:ROOT:-/opt/My Tools}/server.js", "${workspaceFolder}"],
        env: { TOKEN: "${env:AC_AUGGIE_TOKEN}" },
      },
    });
    const ctx = buildCtx(projectDir, connector);
    adapter.installServer(ctx);
    expect(readJson(path).mcpServers.example).toEqual({
      command: "/opt/My Tools/node",
      args: ["${ROOT:-/opt/My Tools}/server.js", "${workspaceFolder}"],
      env: { TOKEN: "${AC_AUGGIE_TOKEN}" },
    });
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    adapter.uninstallServer(ctx);
    expect(readJson(path)).toEqual(before);
    expect(existsSync(join(home, ".augment"))).toBe(false);
  });

  it.each(["http", "sse"] as const)("renders user %s with native URL and header refs", transport => {
    const { home, projectDir } = freshHomeProject();
    const connector = defineConnector({
      id: "example",
      server: {
        transport,
        url: "https://${env:DOMAIN}/mcp",
        headers: { Authorization: "Bearer ${env:AC_AUGGIE_TOKEN}" },
      },
    });
    const ctx = buildCtx(projectDir, connector, "user");
    const path = join(home, ".augment", "settings.json");
    adapter.installServer(ctx);
    expect(adapter.detectInstalled(projectDir)).toMatchObject({ scope: "user", configPath: path });
    expect(readJson(path).mcpServers.example).toEqual({
      type: transport, url: "https://${DOMAIN}/mcp",
      headers: { Authorization: "Bearer ${AC_AUGGIE_TOKEN}" },
    });
  });
});

describe("Auggie native hooks", () => {
  isolateEnv();

  it("maps PromptSubmit, merges nested tool hooks and keeps MCP plus user commands intact", () => {
    const { projectDir } = freshHomeProject();
    const handler = () => {};
    const ctx = buildCtx(projectDir, defineConnector({
      id: "sample",
      server: { transport: "http", url: "https://example.org/mcp" },
      hooks: {
        PreToolUse: { matcher: "edit|write", handler }, PostToolUse: { handler },
        UserPromptSubmit: { handler }, SessionStart: { handler }, SessionEnd: { handler },
        Stop: { handler }, Notification: { handler }, PreCompact: { handler },
      },
    }));
    adapter.installServer(ctx);
    const path = adapter.getHookConfigPath(ctx);
    const changes = adapter.installHooks(ctx);
    expect(changes.filter(c => c.action === "warn")).toMatchObject([{ detail: expect.stringContaining("PreCompact") }]);
    const cfg = readJson(path);
    expect(Object.keys(cfg.hooks).sort()).toEqual([
      "Notification", "PostToolUse", "PreToolUse", "PromptSubmit", "SessionEnd", "SessionStart", "Stop",
    ]);
    expect(cfg.hooks.PreToolUse[0].matcher).toBe("edit|write");
    expect(cfg.hooks.PromptSubmit[0].hooks[0].command).toContain("hook auggie UserPromptSubmit --connector sample");
    expect(adapter.installHooks(ctx).filter(c => c.action === "skip")).toHaveLength(7);
    expect(adapter.getHealthChecks(ctx).map(c => c.check().status)).toEqual(Array(8).fill("OK"));
    const custom = { type: "command", command: "my-hook", timeout: 1000 };
    cfg.hooks.PreToolUse[0].hooks.push(custom);
    writeFileSync(path, JSON.stringify(cfg));
    adapter.uninstallHooks(ctx);
    expect(readJson(path)).toEqual({
      mcpServers: cfg.mcpServers,
      hooks: { PreToolUse: [{ matcher: "edit|write", hooks: [custom] }] },
    });
  });

  it("avoids clobbering invalid settings", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: "sample", hooks: { Stop: { handler: () => {} } },
    }), "user");
    mkdirSync(join(home, ".augment"));
    const path = adapter.getHookConfigPath(ctx);
    writeFileSync(path, "{broken");
    expect(adapter.installHooks(ctx)[0]?.action).toBe("warn");
    expect(readFileSync(path, "utf8")).toBe("{broken");
  });

  it("uses Auggie's conversation, workspace, prompt, notification and tool fields", () => {
    const raw = { conversation_id: "conv", workspace_roots: ["/app"], connector: "sample" };
    expect(adapter.parseEvent("SessionStart", raw)).toMatchObject({
      sessionId: "conv", projectDir: "/app", source: "startup", connectorId: "sample", hostPlatform: "auggie",
    });
    expect(adapter.parseEvent("UserPromptSubmit", { ...raw, user_prompt: "task" })).toMatchObject({ prompt: "task" });
    expect(adapter.parseEvent("Notification", { ...raw, notification_message: "notice" })).toMatchObject({ message: "notice" });
    expect(adapter.parseEvent("PostToolUse", {
      ...raw, tool_name: "read", tool_input: { path: "notes" }, tool_error: "missing", tool_is_error: true,
    })).toMatchObject({ toolName: "read", toolInput: { path: "notes" }, toolOutput: "missing", isError: true });
  });

  it("only emits controls that Auggie reads for the relevant event", () => {
    for (const decision of ["deny", "ask"] as const) {
      const reply = adapter.formatReply("PreToolUse", { decision, reason: "approval required" });
      expect(JSON.parse(reply.stdout).hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "approval required",
      });
    }
    const modified = adapter.formatReply("PreToolUse", { decision: "modify", updatedInput: { a: 1 } });
    expect(JSON.parse(modified.stdout).hookSpecificOutput.updatedInput).toEqual({ a: 1 });
    const context = adapter.formatReply("PostToolUse", { decision: "context", additionalContext: "note" });
    expect(JSON.parse(context.stdout).hookSpecificOutput).toEqual({ hookEventName: "PostToolUse", additionalContext: "note" });
    expect(adapter.formatReply("SessionStart", { decision: "context", additionalContext: "x" }).stdout).toBe("");
    expect(adapter.formatReply("PreToolUse", { decision: "allow" }).stdout).toBe("");
  });
});

describe("Auggie content", () => {
  isolateEnv();

  it("does not fall back to user settings when a different scope is requested", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      server: { transport: "stdio", command: "node" },
      hooks: { Stop: { handler: () => {} } },
      commands: [{ name: "audit", prompt: "Inspect" }],
      skills: [{ name: "docs", description: "Find docs", body: "Read" }],
      subagents: [{ name: "reader", description: "Reader", prompt: "Summarize" }],
      memory: [{ content: "Use focused tests" }],
    }), "managed");
    for (const method of ["installServer", "installHooks", "installCommands",
      "installSkills", "installSubagents", "installMemory"] as const) {
      expect(adapter[method](ctx)[0]?.action).toBe("warn");
    }
    expect(existsSync(join(home, ".augment"))).toBe(false);
  });

  it.each(["project", "user"] as const)("round trips %s rules, commands, skills and subagents", scope => {
    const { home, projectDir } = freshHomeProject();
    const dir = join(scope === "project" ? projectDir : home, ".augment");
    const ctx = buildCtx(projectDir, defineConnector({
      id: "example",
      commands: [{ name: "audit", prompt: "Inspect $ARGUMENTS", model: "sonnet", argumentHint: "[file]" }],
      skills: [{ name: "docs", description: "Find docs", body: "Read", resources: { "refs/a.md": "A" } }],
      subagents: [{ name: "reader", description: "Reader", prompt: "Summarize", readonly: true, tools: { deny: ["grep"] } }],
      memory: [{ content: "Use focused tests" }],
    }), scope);
    const command = join(dir, "commands", "audit.md");
    const skill = join(dir, "skills", "docs", "SKILL.md");
    const agent = join(dir, "agents", "reader.md");
    const rule = join(dir, "rules", "agent-connector.md");
    mkdirSync(join(dir, "rules"), { recursive: true });
    writeFileSync(rule, "Existing rule.\n");
    adapter.installCommands(ctx);
    adapter.installSkills(ctx);
    adapter.installSubagents(ctx);
    adapter.installMemory(ctx);
    expect(splitFrontmatter(readFileSync(command, "utf8")).frontmatter).toMatchObject({ model: "sonnet", "argument-hint": "[file]" });
    expect(readFileSync(skill, "utf8")).toContain("name: docs");
    expect(readFileSync(join(dir, "skills", "docs", "refs", "a.md"), "utf8")).toBe("A");
    expect(splitFrontmatter(readFileSync(agent, "utf8")).frontmatter).toMatchObject({
      name: "reader", tools: "read, grep, find, ls", disabled_tools: ["grep"],
    });
    expect(readFileSync(rule, "utf8")).toContain("Use focused tests");
    writeFileSync(command, "User edit");
    adapter.uninstallCommands(ctx);
    adapter.uninstallSkills(ctx);
    adapter.uninstallSubagents(ctx);
    adapter.uninstallMemory(ctx);
    expect(readFileSync(command, "utf8")).toBe("User edit");
    expect(existsSync(skill)).toBe(false);
    expect(existsSync(agent)).toBe(false);
    expect(readFileSync(rule, "utf8").trim()).toBe("Existing rule.");
  });
});
