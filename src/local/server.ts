import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { ADAPTER_REGISTRY } from "../adapters/registry.js";
import { featuredHostIds } from "../core/featured-hosts.js";
import { dataRoot } from "../core/paths.js";
import { inventory } from "../manager/inventory.js";
import { ManagerEdits } from "../manager/settings.js";
import { managerUsage } from "../manager/usage.js";
import { VaultStore, VaultError } from "../vault/store.js";
import { editVault, VaultRequests } from "../vault/requests.js";

const uiRoot = new URL(import.meta.url.endsWith(".ts") ? "../" : "./", import.meta.url);
const assets: Record<string, string> = {
  "/local.css": "local/ui/local.css",
  "/": "manager/ui/index.html", "/index.html": "manager/ui/index.html",
  "/manager.css": "manager/ui/manager.css", "/manager.js": "manager/ui/manager.js",
  "/vault": "vault/ui/index.html", "/vault.css": "vault/ui/vault.css",
  "/vault.js": "vault/ui/vault.js", "/local.js": "local/ui/local.js",
};

function json(res: ServerResponse, body: unknown, status = 200) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(payload);
}

async function readBody(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new VaultError("invalid-input");
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 32_768) throw new VaultError("invalid-input");
    buffers.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(buffers).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* Reject the request without echoing the source. */ }
  throw new VaultError("invalid-input");
}

export function projectPath(path: unknown): string {
  if (path === "" || path === undefined) return "";
  if (typeof path === "string" && isAbsolute(path)) {
    try { if (statSync(path).isDirectory()) return realpathSync(path); } catch { /* report below */ }
  }
  throw new VaultError("Choose an existing absolute project directory.");
}

interface Options {
  mode: "manager" | "vault" | "vault-mcp";
  project?: string;
  store?: VaultStore;
  open?: (url: string) => Promise<void>;
}

export async function startLocal(options: Options) {
  const manager = options.mode === "manager";
  const store = options.store ?? new VaultStore(dataRoot());
  const token = randomBytes(32).toString("hex");
  let origin: string;
  const launchUrl = (page: "approvals" | "keys" | "manager") =>
    origin + (page === "manager" ? "/" : "/vault") + "#launch=" + token + "&page=" + page;
  const requests = options.mode === "vault-mcp" ? new VaultRequests(store, async page => {
    if (!options.open) throw new VaultError("ui-unavailable");
    await options.open(launchUrl(page));
  }) : undefined;

  let project = projectPath(options.project);
  let exclude: string[] = [];
  let edits = new ManagerEdits();
  const hosts = manager ? await Promise.all(ADAPTER_REGISTRY.map(async ({ id, load }) =>
    ({ id, name: (await load()).name, featured: featuredHostIds.has(id) }))) : [];

  async function route(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (!origin || "http://" + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      return json(res, { error: "invalid-origin" }, 403);
    }
    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    if (url.origin !== origin) return json(res, { error: "invalid-origin" }, 403);
    if (req.method === "GET" && Object.hasOwn(assets, path)) {
      const asset = assets[path]!;
      if (!manager && asset.startsWith("manager/")) return json(res, {error:"not-found"}, 404);
      const type = asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "text/html";
      const data = readFileSync(new URL(asset, uiRoot));
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      res.end(data);
      return;
    }
    if (req.headers["x-ac-local"] !== token) return json(res, { error: "invalid-session" }, 403);
    if (path === "/api/vault" && req.method === "GET") {
      const shared = requests ? store.search(requests.caller, "", true) : [];
      const pending = requests?.pending().map(req => ({
        ...req,
        available: req.kind === "save" || shared.some(item => item.id === req.itemId && item.updatedAt === req.updatedAt),
      })) ?? [];
      return json(res, { manager, status: store.status(), items: store.list(), activity: store.activity(),
        requests: pending, caller: requests?.caller ?? null });
    }
    if (req.method === "POST" && path.startsWith("/api/vault/")) {
      return json(res, editVault(store, requests, path.slice("/api/vault/".length), await readBody(req)));
    }
    if (manager && path === "/api/settings" && (req.method === "POST" || req.method === "GET")) {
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
    if (manager && req.method === "POST" && path === "/api/server-toggle") {
      const body = await readBody(req);
      try { edits.apply(body.id); }
      catch { throw new VaultError("Could not apply this change. Refresh and review the server settings again."); }
      return json(res, { ok: true });
    }
    if (manager && req.method === "GET") {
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

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent) return res.end();
      if (error instanceof VaultError) json(res, { error: error.code }, 400);
      else json(res, { error: "local-operation-failed" }, 500);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot start local UI");
  origin = "http://127.0.0.1:" + address.port;
  return {
    url: launchUrl(manager ? "manager" : "keys"),
    requests,
    close() {
      server.close();
      server.closeAllConnections();
      requests?.close();
    },
  };
}
