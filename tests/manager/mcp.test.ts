import { PassThrough, Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { managerTools } from "../../src/manager/mcp.js";
import { McpError, serveStdio, type McpTool } from "../../src/manager/stdio.js";
import type { Inventory } from "../../src/manager/types.js";

const mocks = vi.hoisted(() => ({ inventory: vi.fn(), managerUsage: vi.fn() }));
vi.mock("../../src/manager/inventory.js", () => ({ inventory: mocks.inventory }));
vi.mock("../../src/manager/usage.js", () => ({ managerUsage: mocks.managerUsage }));

const rpc = (method: string, id?: number, params?: object) => JSON.stringify({ jsonrpc: "2.0", method, id, params });
const init = rpc("initialize", 0, { protocolVersion: "2025-03-26" });
const call = (name: string, args: object = {}, id = 1) => rpc("tools/call", id, { name, arguments: args });

async function exchange(lines: string[], tools: McpTool[] = managerTools("/fixed/path")) {
  const output = new PassThrough();
  let result = "";
  output.setEncoding("utf8");
  output.on("data", chunk => { result += chunk; });
  const bytes = Buffer.from(lines.join("\n"));
  await serveStdio("local", tools, {
    input: Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]), output,
  });
  return result.trim().split("\n").map(line => JSON.parse(line));
}

describe("MCP stdio transport", () => {
  it("negotiates, handles notifications, lists read-only tools and responds to ping", async () => {
    const replies = await exchange([init, rpc("notifications/initialized"), rpc("tools/list", 1), rpc("ping", 2)]);
    expect(replies.map(r => r.id)).toEqual([0, 1, 2]);
    expect(replies[0].result.protocolVersion).toBe("2025-03-26");
    const tools = replies[1].result.tools;
    expect(tools.map((tool: McpTool) => tool.name)).toEqual([
      "manager_hosts", "manager_servers", "manager_skills", "manager_hooks", "manager_health", "manager_usage",
    ]);
    for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("does not invoke a tool before initialize, via a notification, or with unrecognized arguments", async () => {
    const run = vi.fn();
    const tools = [{ name: "test", description: "test", run, inputSchema: {
      type: "object", properties: { alias: { type: "string" } }, required: ["alias"], additionalProperties: false,
    } }];
    const replies = await exchange([
      call("test", { alias: "a" }), init, rpc("tools/call", undefined, { name: "test", arguments: { alias: "a" } }),
      call("test", {}), call("test", { alias: true }), call("test", { alias: "a", value: "private" }),
      call("invalid"), rpc("unknown", 6),
    ], tools);
    expect(replies.map(r => r.error?.code)).toEqual([-32002, undefined, -32602, -32602, -32602, -32602, -32601]);
    expect(run).not.toHaveBeenCalled();
    expect(JSON.stringify(replies)).not.toContain("private");
  });

  it("preserves split UTF-8 labels and escapes multiline replies in a single frame", async () => {
    const bytes = Buffer.from(init + "\n" + call("echo", { alias: "공개 이름" }) + "\n");
    const split = bytes.indexOf("공") + 1;
    const output = new PassThrough();
    let result = "";
    output.on("data", chunk => { result += chunk.toString("utf8"); });
    await serveStdio("local", [{
      name: "echo", description: "test", inputSchema: { type: "object", properties: { alias: {type: "string"} } },
      run: ({alias}) => ({ alias, message: "first\nsecond" }),
    }], { input: Readable.from([bytes.subarray(0, split), bytes.subarray(split)]), output });
    const lines = result.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(JSON.parse(lines[1]!).result.content[0].text)).toEqual({ alias: "공개 이름", message: "first\nsecond" });
  });

  it("recovers from malformed and oversized requests and suppresses raw errors", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("private")).mockRejectedValueOnce(new McpError("Try again"));
    const replies = await exchange(["{", "x".repeat(150000), init, call("test"), call("test")],
      [{ name: "test", description: "test", run, inputSchema: { type: "object" } }]);
    expect(replies[0].error.code).toBe(-32700);
    expect(replies[1].error.code).toBe(-32600);
    expect(replies[3].result.isError).toBe(true);
    expect(replies[4].result.content[0].text).toBe("Try again");
    expect(JSON.stringify(replies)).not.toContain("private");
  });
});

describe("read-only manager MCP", () => {
  const base = { host: "cursor", scope: "user", name: "docs", managed: false, source: "/private/source" } as const;
  const snapshot: Inventory = {
    at: 123,
    hosts: [{ id: base.host, name: "Cursor", scope: "user", evidence: "/private/project",
      surfaces: { servers: "read", skills: "read", hooks: "read" } }],
    servers: [{ ...base, transport: "stdio", conflict: true }],
    skills: [{ ...base, name: "/private/skill" }, { ...base, scope: "project" }],
    hooks: [{ ...base, name: "PreToolUse" }],
    issues: [{ host: "cursor", scope: "user", severity: "warn", message: "Invalid MCP entry.", advice: "Check configuration." }],
  };
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.inventory.mockResolvedValue(snapshot);
  });

  it("keeps raw paths local, preserves scope and distinguishes managed items from conflicts", async () => {
    const replies = await exchange([init, call("manager_hosts"), call("manager_servers"),
      call("manager_skills", { scope: "user" }), call("manager_hooks"), call("manager_health")]);
    expect(mocks.inventory).toHaveBeenCalledWith({ project: "/fixed/path" });
    const data = replies.slice(1).map(r => JSON.parse(r.result.content[0].text));
    expect(data[0].items[0].name).toBe("Cursor");
    expect(data[1].items[0]).toMatchObject({ managed: false, conflict: true });
    expect(data[2].total).toBe(1);
    expect(data[3].items[0].name).toBe("PreToolUse");
    expect(data[4].items[0].severity).toBe("warn");
    expect(JSON.stringify(data)).not.toContain("/private");
  });

  it("does not accept project paths or invalid scopes, and pages filtered results", async () => {
    mocks.inventory.mockResolvedValue({ ...snapshot, skills: Array(102).fill(base) });
    const replies = await exchange([init, call("manager_hosts", { project: "/other" }),
      call("manager_skills", { scope: "other" }), call("manager_skills", { host: "cursor" }),
      call("manager_skills", { host: "cursor", offset: 100 })]);
    expect(replies[1].error.code).toBe(-32602);
    expect(replies[2].error.code).toBe(-32602);
    expect(mocks.inventory).toHaveBeenCalledTimes(2);
    expect(JSON.parse(replies[3].result.content[0].text).nextOffset).toBe(100);
    expect(JSON.parse(replies[4].result.content[0].text).items).toHaveLength(2);
  });

  it("limits usage to aggregates and excludes raw reader errors and session details", async () => {
    mocks.managerUsage.mockResolvedValue({ days: 3, at: 10, sinceMs: 1, total: { total: 7 }, sources: [],
      groups: { platform: [{ key: "codex", total: 7 }], session: ["private"] }, skipped: ["private"] });
    const replies = await exchange([init, call("manager_usage", { days: 0 }),
      call("manager_usage", { days: 3, host: "codex" })]);
    expect(replies[1].result.isError).toBe(true);
    expect(mocks.managerUsage).toHaveBeenCalledOnce();
    expect(mocks.managerUsage).toHaveBeenCalledWith({ days: 3, host: "codex" });
    expect(JSON.parse(replies[2].result.content[0].text).platforms).toEqual([{ key: "codex", total: 7 }]);
    expect(JSON.stringify(replies)).not.toContain("private");
  });
});

it("collects host preferences before scanning and omits declined details", async () => {
  mocks.managerUsage.mockReset().mockResolvedValue({ total: { total: 42 }, sources: ["private"], groups: { platform: ["private"] } });
  const run = managerTools().find(t => t.name === "manager_usage")!.run;
  const signal = new AbortController().signal;
  const args = { interactive: true };
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "ac-manager-test-"));
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", root);
  try {
    expect(await run(args)).toEqual({ status: "unavailable" });
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
  const responses = ["Today", "Yes", "Deny", "Last 30 days", "No", "Approve once"];
  const elicit = async () => ({ action: "accept", content: { choice: responses.shift() } });
  expect(await run(args, { elicit, signal })).toEqual({ status: "declined" });
  expect(mocks.managerUsage).not.toHaveBeenCalled();
  const result = await run(args, { elicit, signal });
  expect(result).toMatchObject({ days: 30, total: { total: 42 } });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(mocks.managerUsage).toHaveBeenCalledOnce();
});
