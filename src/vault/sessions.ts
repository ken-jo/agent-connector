/** Where agent-vault run finds the MCP session that asks the user. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import type { RunReply, RunRequest } from "./requests.js";

export interface Session { caller: string; port: number; token: string }
const file = /^(session-[0-9a-f]{16})\.json$/;

function remove(path: string) {
  try { unlinkSync(path); } catch { /* Already gone. */ }
}

/** The token is only for this user's own programs, like the key store itself. */
export function publishSession(vault: string, caller: string, port: number) {
  const token = randomBytes(32).toString("hex");
  const dir = join(vault, "sessions");
  const path = join(dir, caller + ".json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ pid: process.pid, port, token }), { flag: "wx", mode: 0o600 });
  const expected = Buffer.from("Bearer " + token);
  return {
    accepts(header: unknown) {
      const given = Buffer.from(typeof header === "string" ? header : "");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
    close: () => remove(path),
  };
}

export function openSessions(vault: string): Session[] {
  const dir = join(vault, "sessions");
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap(name => {
    const caller = file.exec(name)?.[1];
    if (!caller) return [];
    try {
      const { pid, port, token } = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isInteger(port) || port <= 0 || port > 65535 || !/^[0-9a-f]{64}$/.test(token)) return [];
      try { process.kill(pid, 0); }
      catch (error) {
        // The host was killed before it could clean up.
        if ((error as NodeJS.ErrnoException).code === "ESRCH") { remove(join(dir, name)); return []; }
      }
      return [{ caller, port, token }];
    } catch { return []; }
  });
}

/** Waits as long as the user needs. The session ends the wait after five minutes. */
export function askSession({ port, token }: Session, body: RunRequest): Promise<RunReply> {
  return new Promise((resolve, reject) => {
    // Its own agent, so a proxy set for the shell never sees this request.
    const req = request({ host: "127.0.0.1", port, path: "/run", method: "POST", agent: false,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", chunk => { text += chunk; }).once("error", reject).once("end", () => {
        try {
          const reply = JSON.parse(text);
          if (res.statusCode === 200 && (Array.isArray(reply.secrets) || typeof reply.error === "string")) resolve(reply);
          else reject(new Error());
        } catch (error) { reject(error as Error); }
      });
    });
    req.once("error", reject);
    req.end(JSON.stringify(body));
  });
}
