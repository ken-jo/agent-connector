import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { managerUsage } from "../../src/manager/usage.js";
import { emptyTokens } from "../../src/usage/aggregate.js";
import { USAGE_READER_REGISTRY } from "../../src/usage/registry.js";
import * as scan from "../../src/usage/scan.js";
import type { UsageRecord } from "../../src/usage/types.js";

const mockNow = new Date(2026, 11, 14, 9, 32).getTime();
const midnight = new Date(2026, 11, 14).getTime();

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    platformId: "claude-code", modelId: "CLAUDE-SONNET-4-20260505",
    providerId: "private-provider", ts: mockNow, messageCount: 1,
    sessionId: "private-session", projectKey: "/private-user/site",
    dedupKey: "private-request", agent: "private-agent",
    tokens: { ...emptyTokens(), input: 80, cacheRead: 20 },
    confidence: "host-reported", ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("manager host usage", () => {
  it("reads a real scoped fixture, respects local calendar bounds and hides raw identifiers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ac-manager-usage-"));
    try {
      const projects = join(dir, ".claude", "projects");
      vi.stubEnv("AGENT_CONNECTOR_CLAUDE_CODE_DIR", projects);
      vi.spyOn(Date, "now").mockReturnValue(mockNow);
      mkdirSync(join(projects, "-Users-private-user-site"), { recursive: true });
      const lines = [midnight - 1, midnight, mockNow, mockNow + 1].map((ts, i) =>
        JSON.stringify({
          type: "assistant", timestamp: new Date(ts).toISOString(), requestId: "private-request-" + i,
          message: { id: "private-id-" + i, model: "claude-sonnet-4", usage: { input_tokens: 17, output_tokens: 13 } },
        }));
      writeFileSync(join(projects, "-Users-private-user-site", "private-session.jsonl"), lines.join("\n"));
      const result = await managerUsage({ days: 1, host: "claude-code" });
      expect(result.sinceMs).toBe(midnight);
      expect(result.sources).toEqual([{ platformId: "claude-code", kind: "local", status: "data" }]);
      expect(result.total).toMatchObject({ total: 60, messages: 2, sessions: 1, lastTs: mockNow });
      expect(result.groups.day[0]?.key).toBe("2026-12-14");
      expect(result.groups.session[0]?.key).toMatch(/^Session [0-9a-f]{12}$/);
      expect(result.groups.project[0]?.key).toMatch(/^Project [0-9a-f]{12}$/);
      expect(result.costCoverage).toBe("none");
      expect(JSON.stringify(result)).not.toContain("private");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ranks all five dimensions and separates same-named projects and host-local sessions", async () => {
    vi.spyOn(Date, "now").mockReturnValue(mockNow);
    vi.spyOn(scan, "scanUsage").mockResolvedValue({
      records: [
        record({ cost: 0.42 }),
        record({ ts: midnight - 1000, confidence: "host-estimated", modelId: "claude-sonnet-4" }),
        record({ platformId: "codex", modelId: "gpt-5", projectKey: "/private-client/site",
          tokens: { input: 15, output: 12, reasoning: 3, cacheRead: 4, cacheWrite: 1 } }),
      ],
      skipped: [{ platformId: "cursor", reason: "requires sync (no local cache found)" },
        { platformId: "pi", reason: "read error: /private/path" }],
    });
    const result = await managerUsage();
    expect(result.sinceMs).toBe(new Date(2026, 11, 8).getTime());
    expect(result.total).toMatchObject({
      total: 235, sessions: 2, messages: 3, cost: 0.42, confidence: "host-estimated",
      tokens: { input: 175, output: 12, reasoning: 3, cacheRead: 44, cacheWrite: 1 },
    });
    expect(result.costCoverage).toBe("partial");
    expect(result.groups.platform.map(r => r.key)).toEqual(["claude-code", "codex"]);
    expect(result.groups.model.map(r => r.key)).toEqual(["claude-sonnet-4", "gpt-5"]);
    expect(result.groups.session).toHaveLength(2);
    expect(result.groups.project).toHaveLength(2);
    expect(result.groups.day).toHaveLength(2);
    for (const rows of Object.values(result.groups)) {
      expect(rows.reduce((n, row) => n + row.total, 0)).toBe(235);
    }
    expect(result.sources).toContainEqual({ platformId: "cursor", kind: "synced", status: "requires-sync" });
    expect(result.sources).toContainEqual({ platformId: "pi", kind: "local", status: "error" });
    expect(result.sources).toContainEqual({ platformId: "zed", kind: "local", status: "empty" });
    expect(result.skipped).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("does not start excluded or unknown readers, including an empty effective selection", async () => {
    const spy = vi.spyOn(scan, "scanUsage").mockResolvedValue({ records: [], skipped: [] });
    for (const options of [
      { host: "not-a-reader" },
      { host: "codex", exclude: ["codex"] },
      { exclude: USAGE_READER_REGISTRY.map(f => f.platformId) },
    ]) {
      const result = await managerUsage(options);
      expect(result.sources).toEqual([]);
      expect(result.groups.platform).toEqual([]);
      expect(result.total.total).toBe(0);
    }
    expect(spy).not.toHaveBeenCalled();
    await managerUsage({ exclude: ["codex"] });
    expect(spy.mock.calls[0]?.[0]?.platforms).not.toContain("codex");
  });

  it("caps high-cardinality group rows without understating totals or disclosing model paths", async () => {
    vi.spyOn(Date, "now").mockReturnValue(mockNow);
    vi.spyOn(scan, "scanUsage").mockResolvedValue({
      records: Array.from({ length: 108 }, (_, i) => record({
        platformId: "cursor", sessionId: "private-session-" + i, projectKey: "/private/prj-" + i,
        modelId: "/private/path/model-" + i, cost: 0,
      })), skipped: [],
    });
    const result = await managerUsage({ host: "cursor" });
    expect(result.sources[0]).toMatchObject({ kind: "synced", status: "data" });
    expect(result.costCoverage).toBe("complete");
    expect(result.total).toMatchObject({ sessions: 108, cost: 0, total: 10800 });
    expect(result.truncated.sort()).toEqual(["model", "project", "session"]);
    expect(result.groups.model).toHaveLength(100);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it.each([0, -1, 1.5, NaN, 366])("rejects invalid day count %s", async days => {
    await expect(managerUsage({ days })).rejects.toThrow(RangeError);
  });
});
