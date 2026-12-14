import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { dataRoot } from "../core/paths.js";
import { assertConnectorId } from "../core/ids.js";
import { validPrivateInput, type PrivateInputRequest, type PrivateInputStatus } from "./private-input.js";

type Handler = (request: PrivateInputRequest, signal: AbortSignal) => Promise<PrivateInputStatus>;
const statuses = new Set(["saved", "cancelled", "failed", "busy", "duplicate"]);
function endpoint(id: string) {
  assertConnectorId(id);
  return join(dataRoot(), "private-input", id + ".json");
}
function read(path: string) {
  try {
    const { port, token, pid } = JSON.parse(readFileSync(path, "utf8"));
    if (Number.isInteger(port) && port > 0 && port <= 65535 && Number.isSafeInteger(pid) && pid > 0 &&
      typeof token === "string" && /^[a-f0-9]{64}$/.test(token)) return { port, token, pid };
  } catch { /* No receiver registered. */ }
}

/** Only public metadata travels to the user-started companion. The save callback runs there. */
export async function listenForPrivateInput(id: string, handle: Handler) {
  const path = endpoint(id);
  const previous = read(path);
  if (previous) {
    try { process.kill(previous.pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH" && read(path)?.token === previous.token) unlinkSync(path);
    }
  }
  const token = randomBytes(32).toString("hex");
  let active: AbortController | undefined;
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    const end = (status: string) => res.end(statuses.has(status) ? status : "failed");
    if (req.method !== "POST" || req.url !== "/input" || req.headers.origin ||
        req.headers.authorization !== "Bearer " + token || req.headers["content-type"] !== "application/json") {
      res.writeHead(403).end();
      return;
    }
    let body = "";
    try {
      for await (const chunk of req.setEncoding("utf8")) {
        body += chunk;
        if (body.length > 1024) return end("failed");
      }
      const request = JSON.parse(body);
      if (!validPrivateInput(request) || Object.keys(request).length !== 2) return end("failed");
      if (active) return end("busy");
      const controller = active = new AbortController();
      res.once("close", () => controller.abort());
      const timer = setTimeout(() => controller.abort(), 295_000);
      try { end(await handle(request, controller.signal)); }
      finally { clearTimeout(timer); active = undefined; }
    } catch { end("failed"); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    mkdirSync(join(dataRoot(), "private-input"), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify({ token, port: address.port, pid: process.pid }), { flag: "wx", mode: 0o600 });
  } catch {
    server.close();
    throw new Error("Cannot start private input. Check for another running receiver.");
  }
  return {
    close() {
      active?.abort();
      server.close();
      server.closeAllConnections();
      if (read(path)?.token === token) unlinkSync(path);
    },
  };
}

/** Only unavailability before a request is sent permits a different UI. */
export async function requestPrivateInput(id: string, request: PrivateInputRequest, signal?: AbortSignal): Promise<PrivateInputStatus> {
  const target = read(endpoint(id));
  if (!target) return "unavailable";
  if (!validPrivateInput(request)) return "failed";
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) return "cancelled";
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 300_000);
  try {
    const response = await fetch("http://127.0.0.1:" + target.port + "/input", {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { Authorization: "Bearer " + target.token, "Content-Type": "application/json" },
      body: JSON.stringify({ alias: request.alias, provider: request.provider }),
    });
    const status = await response.text();
    return response.ok && statuses.has(status) ? status as PrivateInputStatus : "failed";
  } catch (error) {
    if (signal?.aborted) return "cancelled";
    return (error as {cause?: NodeJS.ErrnoException}).cause?.code === "ECONNREFUSED" ? "unavailable" : "failed";
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
