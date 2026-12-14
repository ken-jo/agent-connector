/** Host-native aggregates shared by the local manager and its read-only MCP. */
import { createHash } from "node:crypto";
import type { PlatformId } from "../core/types.js";
import { addTokens, aggregateBy, emptyTokens, worstConfidence } from "../usage/aggregate.js";
import { USAGE_READER_REGISTRY } from "../usage/registry.js";
import { scanUsage, type SkippedPlatform } from "../usage/scan.js";
import type { UsageGroupBy, UsageRecord, UsageSummary } from "../usage/types.js";

export interface ManagerUsageOptions {
  /** Local calendar days, including today. */
  days?: number;
  host?: string;
  exclude?: readonly string[];
}

interface UsageSource {
  platformId: PlatformId;
  kind: "local" | "synced";
  status: "data" | "empty" | "requires-sync" | "error";
}

export interface ManagerUsage {
  at: number;
  sinceMs: number;
  days: number;
  total: UsageSummary;
  costCoverage: "none" | "partial" | "complete";
  /** Sorted by total descending, then most recent. */
  groups: Record<UsageGroupBy, UsageSummary[]>;
  sources: UsageSource[];
  skipped: SkippedPlatform[];
  truncated: UsageGroupBy[];
}

const MAX_RANKS = 100;
// A provider/model identifier is displayable. URLs, drive paths, file
// paths and unbounded text get the same treatment as a project path.
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}(?:\/[a-z0-9][a-z0-9._-]{0,63})?(?::[a-z0-9._-]{1,32})?$/;

// Project labels can themselves contain whole encoded paths. Never send raw
// project keys or session ids to the browser, exports or the MCP client.
function alias(kind: string, key: string): string {
  return kind + " " + createHash("sha256").update(key).digest("hex").slice(0, 12);
}

function totalOf(platforms: UsageSummary[]): UsageSummary {
  const total: UsageSummary = {
    key: "total", total: 0, tokens: emptyTokens(), sessions: 0,
    messages: 0, confidence: "host-reported", lastTs: 0,
  };
  for (const row of platforms) {
    total.tokens = addTokens(total.tokens, row.tokens);
    total.total += row.total;
    total.sessions += row.sessions;
    total.messages += row.messages;
    total.confidence = worstConfidence(total.confidence, row.confidence);
    total.lastTs = Math.max(total.lastTs, row.lastTs);
    if (row.cost !== undefined) total.cost = (total.cost ?? 0) + row.cost;
  }
  return total;
}

export async function managerUsage(opts: ManagerUsageOptions = {}): Promise<ManagerUsage> {
  const days = opts.days ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new RangeError("days must be an integer from 1 to 365");
  }
  const at = Date.now();
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const sinceMs = start.getTime();

  const readers = USAGE_READER_REGISTRY.filter(({ platformId }) =>
    (opts.host === undefined || opts.host === platformId) && !opts.exclude?.includes(platformId));
  const platforms = readers.map(r => r.platformId);
  // scanUsage deliberately treats [] as "all". Honor an empty selection here.
  const scan = platforms.length ? await scanUsage({ sinceMs, platforms }) : { records: [], skipped: [] };
  const allowed = new Set(platforms);
  const records: UsageRecord[] = [];
  let priced = 0;
  for (const rec of scan.records) {
    if (!allowed.has(rec.platformId) || !(rec.ts >= sinceMs && rec.ts <= at)) continue;
    // Namespace local session IDs before counting distinct sessions, and group
    // same-named projects by complete key. Keep the scanner's records intact.
    records.push({
      ...rec,
      sessionId: rec.platformId + ":" + rec.sessionId,
      projectLabel: rec.projectKey ?? rec.projectLabel,
    });
    if (rec.cost !== undefined) priced++;
  }

  const truncated: UsageGroupBy[] = [];
  function ranks(by: "project" | "session" | "model"): UsageSummary[] {
    const rows = aggregateBy(records, by);
    if (rows.length > MAX_RANKS) truncated.push(by);
    return rows.slice(0, MAX_RANKS).map(row => {
      if (by === "session") row.key = alias("Session", row.key);
      if (by === "project" && row.key !== "(no project)") row.key = alias("Project", row.key);
      if (by === "model" && !MODEL_ID.test(row.key)) row.key = alias("Model", row.key);
      return row;
    });
  }

  const platform = aggregateBy(records, "platform");
  const sources = readers.map(({ platformId, kind }): UsageSource => {
    const skip = scan.skipped.find(s => s.platformId === platformId);
    const status = skip
      ? (skip.reason.startsWith("requires sync") ? "requires-sync" : "error")
      : (platform.some(p => p.key === platformId) ? "data" : "empty");
    return { platformId, kind, status };
  });
  // Reader failures can contain local paths. Keep only known categories.
  const skipped = sources.filter(s => s.status === "error" || s.status === "requires-sync")
    .map(({ platformId, status }) => ({
      platformId,
      reason: status === "error" ? "Reader unavailable" : "No synced cache data for this period",
    }));
  return {
    at, sinceMs, days, total: totalOf(platform), sources, skipped, truncated,
    costCoverage: priced === 0 ? "none" : priced < records.length ? "partial" : "complete",
    groups: { platform, day: aggregateBy(records, "day"), project: ranks("project"),
      session: ranks("session"), model: ranks("model") },
  };
}
