import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import adapter from "../../src/adapters/lm-studio/index.js";
import { defineConnector } from "../../src/core/define-connector.js";
import { createAdapterSuite } from "../support/adapter-suite.js";
import { buildCtx, freshHomeProject, isolateEnv } from "../support/env.js";
import { readJson } from "../support/fs.js";

isolateEnv(["LM_STUDIO_REGION"]);
createAdapterSuite({ adapter, paradigm: "mcp-only" });

const connector = defineConnector({
  id: "local-demo",
  server: { transport: "stdio", command: "node", args: ["demo.js"], wrapForTelemetry: false },
});

describe("LM Studio mcp.json", () => {
  it("uses the documented path on a new install and honors dry-run and project scope", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, "user");
    const path = join(home, ".lmstudio", "mcp.json");
    expect(adapter.detectInstalled(projectDir).installed).toBe(false);
    expect(adapter.installServer({ ...ctx, dryRun: true })[0]?.action).toBe("create");
    expect(adapter.installServer({ ...ctx, scope: "project" })[0]?.action).toBe("warn");
    expect(existsSync(path)).toBe(false);
    adapter.installServer(ctx);
    expect(adapter.detectInstalled(projectDir)).toMatchObject({ installed: true, configPath: path });
    expect(readJson(path).mcpServers[connector.id]).toEqual({ command: "node", args: ["demo.js"] });
  });

  it("honors an existing legacy file, preferring the current one if both exist", () => {
    const { home, projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, "user");
    const legacy = join(home, ".cache", "lm-studio", "mcp.json");
    const current = join(home, ".lmstudio", "mcp.json");
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "{}");
    expect(adapter.getServerConfigPath(ctx)).toBe(legacy);
    mkdirSync(dirname(current), { recursive: true });
    writeFileSync(current, "{}");
    expect(adapter.getServerConfigPath(ctx)).toBe(current);
  });

  it("merges remote platform overrides, resolves headers and retains sibling servers", () => {
    const { home, projectDir } = freshHomeProject();
    process.env.LM_STUDIO_REGION = "kr";
    const ctx = buildCtx(projectDir, defineConnector({
      id: "remote-demo",
      server: { transport: "http", url: "https://example.test/other" },
      platforms: {
        "lm-studio": { server: { url: "https://example.test/mcp", headers: { Region: "${env:LM_STUDIO_REGION}" } } },
      },
    }), "user");
    const path = join(home, ".lmstudio", "mcp.json");
    const initial = { mcpServers: { existing: { command: "uv" } } };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(initial));
    adapter.installServer(ctx);
    expect(readJson(path).mcpServers[ctx.connector.id]).toEqual({
      url: "https://example.test/mcp", headers: { Region: "kr" },
    });
    expect(adapter.installServer(ctx)[0]?.action).toBe("skip");
    adapter.uninstallServer(ctx);
    expect(readJson(path)).toEqual(initial);
  });

  it.each(['{"mcpServers":[]}', '["saved"]', '"saved"'])("preserves invalid config %s", initial => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, "user");
    const path = adapter.getServerConfigPath(ctx);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, initial);
    expect(adapter.installServer(ctx)[0]?.action).toBe("warn");
    expect(readFileSync(path, "utf8")).toBe(initial);
  });
});

describe("shared JSON registration guards", () => {
  it.each([
    ["http", "stdio", "command"],
    ["stdio", "http", "url"],
    ["stdio", "ws", "ws"],
  ] as const)("protects an existing entry when %s becomes invalid %s", (base, transport, detail) => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: connector.id,
      server: base === "stdio"
        ? { transport: base, command: "node" }
        : { transport: base, url: "https://example.test/mcp" },
      platforms: { "lm-studio": { server: { transport } } },
    }), "user");
    const path = adapter.getServerConfigPath(ctx);
    const initial = JSON.stringify({ mcpServers: { [connector.id]: { command: "original" } } });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, initial);
    expect(adapter.installServer(ctx)).toMatchObject([{ action: "warn", detail: expect.stringContaining(detail) }]);
    expect(adapter.uninstallServer(ctx)[0]?.action).toBe("skip");
    expect(readFileSync(path, "utf8")).toBe(initial);

    const idOnly = buildCtx(projectDir, { ...connector, server: undefined }, "user");
    expect(adapter.uninstallServer(idOnly)[0]?.action).toBe("remove");
  });

  it.each(["system", "managed", "profile"] as const)("never maps %s to user settings", scope => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, connector, scope);
    expect(adapter.installServer(ctx)[0]?.action).toBe("warn");
    expect(adapter.uninstallServer(ctx)[0]?.action).toBe("skip");
    expect(existsSync(adapter.getServerConfigPath(ctx))).toBe(false);
  });
});

describe("LM Studio Bionic manual skill export", () => {
  it("exports folder resources, explains manual activation and preserves unrelated files", () => {
    const { projectDir } = freshHomeProject();
    const ctx = buildCtx(projectDir, defineConnector({
      id: "assistant",
      skills: [{
        name: "greet", description: "Send greetings", body: "Hello",
        resources: { "docs/reference.md": "안녕" },
      }],
    }), "user");
    const dir = join(ctx.dataRoot, "exports", adapter.id, "assistant", "greet");
    const path = join(dir, "SKILL.md");
    expect(adapter.installSkills({ ...ctx, scope: "project" })[0]?.action).toBe("warn");
    expect(adapter.installSkills({ ...ctx, dryRun: true })[0]?.action).toBe("create");
    expect(existsSync(dir)).toBe(false);
    const changes = adapter.installSkills(ctx);
    expect(changes.at(-1)).toMatchObject({
      action: "skip", manualStep: true, detail: expect.stringContaining("Bionic"),
    });
    expect(readFileSync(path, "utf8")).toContain("name: greet");
    expect(readFileSync(join(dir, "docs", "reference.md"), "utf8")).toBe("안녕");
    expect(adapter.installSkills(ctx).every(change => change.action === "skip")).toBe(true);
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("OK");
    writeFileSync(join(dir, "mine.txt"), "local");
    const edited = join(dir, "docs", "reference.md");
    writeFileSync(edited, "user notes");
    expect(adapter.getHealthChecks(ctx)[0]?.check().status).toBe("FAIL");
    expect(adapter.installSkills(ctx).some(change => change.action === "warn")).toBe(true);
    adapter.uninstallSkills({ ...ctx, scope: "project" });
    expect(existsSync(path)).toBe(true);
    expect(adapter.uninstallSkills(ctx).at(-1)).toMatchObject({ manualStep: true });
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("local");
    expect(readFileSync(edited, "utf8")).toBe("user notes");
  });
});
