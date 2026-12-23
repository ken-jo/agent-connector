import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dataRoot } from "../core/paths.js";
import { LaunchCodes } from "./launch.js";
import { Pages } from "./pages.js";
import { VaultStore, VaultError } from "../vault/store.js";
import { validInterval } from "../vault/protection.js";
import { editVault, VaultRequests, type RunRequest } from "../vault/requests.js";
import { publishSession } from "../vault/sessions.js";

const uiRoot = new URL(import.meta.url.endsWith(".ts") ? "../" : "./", import.meta.url);
const vaultAssets: Record<string, string> = {
  "/jsQR.js": import.meta.url.endsWith(".ts") ? "../node_modules/jsqr/dist/jsQR.js" : "vault/ui/jsQR.js",
  "/local.css": "local/ui/local.css",
  "/vault": "vault/ui/index.html", "/vault.css": "vault/ui/vault.css",
  "/vault.js": "vault/ui/vault.js", "/local.js": "local/ui/local.js",
};

export function json(res: ServerResponse, body: unknown, status = 200) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(payload);
}

export async function readBody(req: IncomingMessage) {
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

export interface Options {
  mode: "manager" | "vault" | "vault-mcp";
  project?: string;
  store?: VaultStore;
  open?: (url: string) => Promise<void>;
}

function parseRunRequest({ aliases, program, path, command }: Record<string, unknown>): RunRequest {
  const text = (value: unknown, max: number): value is string => typeof value === "string" && !!value && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
  if (!Array.isArray(aliases) || !aliases.length || aliases.length > 12 || !aliases.every(alias => text(alias, 96))
    || !text(program, 255) || !text(path, 4096) || !text(command, 2000)) throw new VaultError("invalid-input");
  return { aliases, program, path, command };
}

interface ManagerRoutes {
  assets: Record<string, string>;
  route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>;
}

export async function startLocalHttp(options: Options, extension?: ManagerRoutes) {
  const manager = !!extension;
  const assets = { ...vaultAssets, ...extension?.assets };
  const store = options.store ?? new VaultStore(dataRoot());
  const launches = new LaunchCodes();
  let origin: string;
  const launchUrl = (page: "approvals" | "keys" | "manager") =>
    origin + (page === "manager" ? "/" : "/vault") + "#launch=" + launches.issue() + "&page=" + page;
  const openTab = async (page: "approvals" | "keys") => {
    if (!options.open) throw new VaultError("ui-unavailable");
    await options.open(launchUrl(page));
  };
  const pages = new Pages(() => {
    try { if (requests?.waiting()) void openTab("approvals").catch(() => {}); } catch { /* The request is still listed. */ }
  });
  const requests = options.mode === "vault-mcp" ? new VaultRequests(store, async page => {
    if (!pages.show(page)) await openTab(page);
  }) : undefined;
  let session: ReturnType<typeof publishSession> | undefined;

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
      const type = asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "text/html";
      const data = readFileSync(new URL(asset, uiRoot));
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      res.end(data);
      return;
    }
    if (path === "/run" && req.method === "POST" && requests) {
      // Not for pages: a browser always sends Origin with a POST.
      if (req.headers.origin || !session?.accepts(req.headers.authorization)) return json(res, { error: "invalid-session" }, 403);
      const body = parseRunRequest(await readBody(req));
      const gone = new AbortController();
      res.once("close", () => gone.abort());
      return json(res, await requests.run(body, gone.signal));
    }
    if (!path.startsWith("/api/")) return json(res, { error: "not-found" }, 404);
    if (path === "/api/launch" && req.method === "POST") {
      const { code, page } = await readBody(req);
      const result = launches.redeem(code, page);
      // Withdraw approvals too. The other reader may already have used them.
      if ("error" in result && result.error === "launch-reused") {
        if (requests) requests.revokeAll();
        else store.protection.invalidate();
      }
      return json(res, result, "error" in result ? 403 : 200);
    }
    const refusal = launches.refusal(req.headers["x-ac-local"]);
    if (refusal) return json(res, { error: refusal }, 403);
    const page = req.headers["x-ac-local"] as string;
    if (path === "/api/watch") {
      const visible = url.searchParams.get("visible") === "1";
      if (req.method === "GET") return pages.connect(page, visible, res);
      if (req.method === "POST") { pages.see(page, visible); return json(res, { ok: true }); }
    }
    if (path === "/api/vault" && req.method === "GET") {
      const protection = store.protection.status();
      if (protection.locked) {
        const waiting = requests?.waiting();
        return json(res, { manager, protection, waiting, open: Object.keys(requests?.opened() ?? {}).length });
      }
      const pending = requests?.pending() ?? [];
      return json(res, { manager, protection, status: store.status(), items: store.list(), activity: store.activity(),
        requests: pending, reads: requests?.reads() ?? [],
        open: requests?.opened() ?? {}, caller: requests?.caller ?? null });
    }
    if (req.method === "POST" && path.startsWith("/api/vault/")) {
      const body = await readBody(req);
      const verb = path.slice("/api/vault/".length);
      if (verb === "lock") {
        store.lockAll();
      } else if (verb === "unlock" || verb === "show-code") {
        const cancel = new AbortController();
        res.once("close", () => cancel.abort());
        if (verb === "show-code") {
          store.protection.requireOpen();
          const unlockToken = typeof body.unlockToken === "string" ? body.unlockToken : undefined;
          if (Object.hasOwn(body, "requestId")) {
            if (!requests) throw new VaultError("invalid-request");
            return json(res, await requests.showAuthentication(body.requestId, cancel.signal, unlockToken));
          }
          if (typeof body.id !== "string" || typeof body.revision !== "string") throw new VaultError("invalid-input");
          return json(res, await store.showCode(body.id, body.revision, cancel.signal, unlockToken));
        }
        const firstDisplay = await store.protection.unlockForUI(cancel.signal);
        return json(res, { ok: true, protection: store.protection.status(), firstDisplay });
      } else if (verb === "refresh-code" || verb === "hide-code") {
        if (typeof body.token !== "string") throw new VaultError("invalid-input");
        if (verb === "refresh-code") return json(res, store.refreshCode(body.token));
        store.hideCode(body.token);
      } else if (verb === "interval") {
        if (!validInterval(body.minutes)) throw new VaultError("invalid-input");
        store.lockAll(body.minutes);
      } else {
        store.protection.requireOpen();
        return json(res, editVault(store, requests, verb, body));
      }
      return json(res, { ok: true, protection: store.protection.status() });
    }
    if (extension) return extension.route(req, res, url);
    json(res, { error: "not-found" }, 404);
  }

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent) return res.end();
      if (error instanceof VaultError) json(res, { error: error.code }, error.code === "vault-locked" ? 423 : 400);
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
  if (requests) {
    // Without it only agent-vault run is unavailable, and it says so.
    try { session = publishSession(store.dir, requests.caller, address.port); } catch { /* Read-only storage. */ }
  }
  return {
    url: launchUrl(manager ? "manager" : "keys"),
    requests,
    close() {
      session?.close();
      pages.close();
      server.close();
      server.closeAllConnections();
      if (options.store) store.protection.invalidate();
      else store.protection.close();
      requests?.close();
    },
  };
}
