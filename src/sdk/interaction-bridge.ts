/** Optional same-user bridge for public preferences. No private input, credentials or authorization. */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { assertConnectorId } from "../core/ids.js";
import { dataRoot } from "../core/paths.js";
import { createInteractions, type InteractionDriver, type InteractionKind, type InteractionOptions, type InteractionResult } from "./interactions.js";

interface Question {
  kind: InteractionKind;
  message: string;
  labels: readonly string[];
}
const failed = { status: "failed" } as const;
const binary = { approve: ["Deny", "Approve once"], confirm: ["No", "Yes"] } as const;

function endpoint(id: string) {
  assertConnectorId(id);
  return join(dataRoot(), "interactions", id + ".json");
}
function read(path: string) {
  try {
    const { port, pid, token } = JSON.parse(readFileSync(path, "utf8"));
    if (Number.isInteger(port) && port > 0 && port <= 65535 && Number.isSafeInteger(pid) && pid > 0 &&
        typeof token === "string" && /^[a-f0-9]{64}$/.test(token)) return { port, pid, token };
    throw Error("Invalid receiver");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("Cannot read interaction receiver");
  }
}
function valid(question: Question) {
  const { kind, message, labels } = question;
  if (!Array.isArray(labels) || typeof message !== "string" || message.length > 1024 ||
      !["approve", "confirm", "select"].includes(kind) || Object.keys(question).length !== 3) return false;
  if (kind !== "select") return labels.length === 0 ||
    (labels.length === 2 && labels.every((label, i) => label === binary[kind][i]));
  return labels.length >= 2 && labels.length <= 50 && labels.every(label =>
    typeof label === "string" && label.length <= 128 && !label.includes("$("));
}

/** Register one user-selected UI for a connector. Close it when the host window goes away. */
export async function listenForInteractions(id: string, driver: InteractionDriver) {
  const path = endpoint(id);
  const previous = read(path);
  if (previous) {
    try { process.kill(previous.pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH" && read(path)?.token === previous.token) unlinkSync(path);
    }
  }
  const ui = createInteractions(driver);
  const token = randomBytes(32).toString("hex");
  let active: AbortController | undefined;
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    if (req.method !== "POST" || req.url !== "/preference" || req.headers.origin !== undefined ||
        req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
        req.headers.authorization !== "Bearer " + token || req.headers["content-type"] !== "application/json") {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    try {
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) {
        body += chunk;
        if (body.length > 16384) return res.writeHead(413).end();
      }
      const question: Question = JSON.parse(body);
      if (!valid(question) || active || res.destroyed) return res.end(JSON.stringify(failed));
      const controller = active = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const { kind, message, labels } = question;
        const options = { signal: controller.signal };
        const answer = kind === "select" ? await ui.select(message, labels, options) : await ui[kind](message, options);
        res.end(JSON.stringify(answer));
      } finally { active = undefined; }
    } catch { res.end(JSON.stringify(failed)); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify({ port: address.port, token, pid: process.pid }), { mode: 0o600, flag: "wx" });
  } catch {
    server.close();
    throw Error("Cannot register interaction receiver. Check for another active window.");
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

/** A missing receiver is the only signal to try another UI. Dismissal is final. */
export async function requestInteraction(id: string, kind: InteractionKind, message: string,
  labels: readonly string[], signal?: AbortSignal,
  { timeoutMs = 125_000 }: Pick<InteractionOptions, "timeoutMs"> = {}): Promise<InteractionResult> {
  if (signal?.aborted) return { status: "cancelled" };
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) return failed;
  const question = { kind, message, labels };
  if (!valid(question)) return failed;
  let target;
  try { target = read(endpoint(id)); } catch { return failed; }
  if (!target) return { status: "unavailable" };
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch("http://127.0.0.1:" + target.port + "/preference", {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + target.token },
      body: JSON.stringify(question),
    });
    if (!response.ok) return failed;
    const answer = await response.json() as InteractionResult;
    if (answer.status === "cancelled" || (kind !== "select" && answer.status === "declined")) {
      return { status: answer.status };
    }
    if (answer.status === "accepted" && (kind === "select" ? labels.includes(answer.value) : answer.value === binary[kind][1])) {
      return { status: "accepted", value: answer.value };
    }
    return failed;
  } catch (error) {
    if (controller.signal.aborted) return { status: "cancelled" };
    return (error as { cause?: NodeJS.ErrnoException }).cause?.code === "ECONNREFUSED" ? { status: "unavailable" } : failed;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
