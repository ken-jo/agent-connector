import { hostInteractions } from "../sdk/host-interactions.js";
import { McpError, serveStdio, type McpTool } from "../sdk/stdio.js";
import type { Inventory } from "./types.js";

const descriptions = {
  hosts: "List detected agent hosts and the inventory state of each surface.",
  servers: "List registered MCP servers, transports and same-name setting conflicts. Registration does not prove live operation.",
  skills: "List discovered skill names and ownership. An exported skill can still require manual import.",
  hooks: "List hook event names and ownership. Hook commands are excluded.",
  issues: "List local configuration diagnostics without running host tools or attempting repairs.",
};

const hostField = { type: "string", description: "Optional host ID from manager_hosts." };
const annotations = { readOnlyHint: true };

function hostFilter(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^[a-z0-9-]{1,64}$/.test(value)) throw new McpError("Invalid host ID.");
  return value;
}

// Local names can be arbitrary file names or config keys. Avoid returning paths,
// command snippets, URLs or opaque token-like names to a model.
function displayId(name: string): string {
  return /^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,79}$/u.test(name)
    && !/(?:[A-Za-z0-9]{24,}|^sk-|^gh[pousr]_|^github_pat_|^AKIA|^xox[baprs]-)/i.test(name)
    ? name : "[private label]";
}

async function inventoryPage(project: string | undefined, surface: keyof typeof descriptions, args: Record<string, unknown>) {
  const host = hostFilter(args.host);
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
    throw new McpError("Invalid offset.");
  }
  const { inventory } = await import("./inventory.js");
  const snapshot: Inventory = await inventory({ project });
  const matching = snapshot[surface].filter(row =>
    (host === undefined || ("id" in row ? row.id : row.host) === host) &&
    (args.scope === undefined || row.scope === args.scope));
  const items = matching.slice(offset, offset + 100).map(row => {
    const { scope } = row;
    if ("id" in row) return { id: row.id, name: row.name, scope, surfaces: row.surfaces };
    const { host } = row;
    if ("severity" in row) {
      // The diagnostics producer uses fixed messages. Never include caught errors.
      return { host, scope, severity: row.severity, message: row.message, advice: row.advice };
    }
    const label = { host, scope, name: displayId(row.name), managed: row.managed };
    if ("transport" in row) return { ...label, transport: row.transport, conflict: row.conflict };
    return label;
  });
  const nextOffset = offset + items.length < matching.length ? offset + items.length : undefined;
  return { at: snapshot.at, total: matching.length, items, nextOffset };
}

/** The project boundary is fixed by the local operator when launching the MCP server. */
export function managerTools(project?: string): McpTool[] {
  const tools = (Object.keys(descriptions) as (keyof typeof descriptions)[]).map((surface): McpTool => ({
    name: "manager_" + (surface === "issues" ? "health" : surface),
    description: descriptions[surface],
    annotations,
    inputSchema: {
      type: "object",
      properties: {
        host: hostField,
        scope: { type: "string", enum: ["user", "project"] },
        offset: { type: "integer", minimum: 0, description: "Continue at nextOffset for another 100 items." },
      },
      additionalProperties: false,
    },
    run: args => inventoryPage(project, surface, args),
  }));
  tools.push({
    name: "manager_usage",
    description: "Summarize local conversation token totals by host, including confidence and source status. No per-tool attribution.",
    annotations,
    inputSchema: {
      type: "object",
      properties: {
        host: hostField,
        interactive: {
          type: "boolean",
          description: "Ask in the host for period, breakdown and approval before reading usage. Uses MCP forms or a connected editor.",
        },
        days: { type: "integer", minimum: 1, maximum: 365, default: 7 },
      },
      additionalProperties: false,
    },
    async run(args, context) {
      const host = hostFilter(args.host);
      const days = args.days ?? 7;
      if (typeof days !== "number" || !Number.isSafeInteger(days) || days < 1 || days > 365) {
        throw new McpError("Select 1 to 365 days.");
      }
      let period = days;
      let breakdown = true;
      if (args.interactive === true) {
        const ui = hostInteractions("agent-manager", context);
        const options = { signal: context?.signal };
        if (args.days === undefined) {
          const periods = new Map([["Today", 1], ["Last 7 days", 7], ["Last 30 days", 30]]);
          const choice = await ui.select("Choose a usage period", [...periods.keys()], options);
          if (choice.status !== "accepted") return { status: choice.status };
          period = periods.get(choice.value)!;
        }
        const detail = await ui.confirm("Include the per-host breakdown and source status?", options);
        if (detail.status !== "accepted" && detail.status !== "declined") return { status: detail.status };
        breakdown = detail.status === "accepted";
        const approval = await ui.approve(
          `Read local usage for ${host ?? "all hosts"} over ${period} day(s) and send ${breakdown ? "totals and host breakdown" : "totals only"} to this agent?`,
          options);
        if (approval.status !== "accepted") return { status: approval.status };
      }
      const { managerUsage } = await import("./usage.js");
      if (context?.signal.aborted && args.interactive) return { status: "cancelled" };
      const { sinceMs, at, total, costCoverage, groups, sources } = await managerUsage({ days: period, host });
      return { days: period, sinceMs, at, total, costCoverage, ...(breakdown ? { platforms: groups.platform, sources } : {}) };
    },
  });
  return tools;
}

export async function runManagerMcp(projectDir?: string): Promise<void> {
  await serveStdio("agent-manager", managerTools(projectDir));
}
