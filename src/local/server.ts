import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ADAPTER_REGISTRY } from "../adapters/registry.js";
import { featuredHostIds } from "../core/featured-hosts.js";
import { inventory } from "../manager/inventory.js";
import { ManagerEdits } from "../manager/settings.js";
import { managerUsage } from "../manager/usage.js";
import { json, readBody, startLocalHttp, VaultError, type LocalOptions } from "@ken-jo/agent-vault/embed";

const uiRoot = new URL(import.meta.url.endsWith(".ts") ? "../manager/ui/" : "./manager/ui/", import.meta.url);
const asset = (name: string) => new URL(name, uiRoot).href;

export function projectPath(path: unknown): string {
  if (path === "" || path === undefined) return "";
  if (typeof path === "string" && isAbsolute(path)) {
    try { if (statSync(path).isDirectory()) return realpathSync(path); } catch { /* report below */ }
  }
  throw new VaultError("Choose an existing absolute project directory.");
}

/** Harness Manager on the local server that Agent Vault provides. */
export async function startManager(options: Omit<LocalOptions, "mode"> & { project?: string }) {
  let project = projectPath(options.project);
  let exclude: string[] = [];
  let edits = new ManagerEdits();
  const hosts = await Promise.all(ADAPTER_REGISTRY.map(async ({ id, load }) =>
    ({ id, name: (await load()).name, featured: featuredHostIds.has(id) })));

  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const path = url.pathname;
    if (path === "/api/settings" && (req.method === "POST" || req.method === "GET")) {
      if (req.method === "POST") {
        const body = await readBody(req);
        if (!Array.isArray(body.exclude) || !body.exclude.every(id => hosts.some(host => host.id === id))) {
          throw new VaultError("Choose known hosts.");
        }
        project = projectPath(body.project);
        edits = new ManagerEdits();
        exclude = [...new Set<string>(body.exclude)];
      }
      return json(res, { project, exclude, hosts });
    }
    if (req.method === "POST" && path === "/api/server-toggle") {
      const body = await readBody(req);
      try { edits.apply(body.id); }
      catch { throw new VaultError("Could not apply this change. Refresh and review the server settings again."); }
      return json(res, { ok: true });
    }
    if (req.method === "GET") {
      if (path === "/api/inventory") {
        edits = new ManagerEdits();
        return json(res, await inventory({ project: project || undefined, exclude, edits }));
      }
      if (path === "/api/usage") {
        const days = Number(url.searchParams.get("days") ?? "7");
        if (!Number.isInteger(days) || days < 1 || days > 365) throw new VaultError("Invalid reporting period.");
        const host = url.searchParams.get("host") || undefined;
        return json(res, await managerUsage({ days, host, exclude }));
      }
    }
    json(res, { error: "not-found" }, 404);
  }
  return startLocalHttp({ mode: "manager", open: options.open }, { route, assets: {
    "/": asset("index.html"), "/index.html": asset("index.html"),
    "/manager.css": asset("manager.css"), "/manager.js": asset("manager.js"),
  } });
}
