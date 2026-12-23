import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { VaultError } from "./protection.js";
import type { readCredential } from "./credentials.js";

type Credential = ReturnType<typeof readCredential>;
type Fields = Record<string, unknown>;
export const remoteActions = ["ssh-disk", "ssh-service", "db-check", "db-count", "db-nulls"] as const;
export type RemoteTask =
  | { action: "ssh-disk" } | { action: "db-check" }
  | { action: "ssh-service"; service: string }
  | { action: "db-count"; table: string }
  | { action: "db-nulls"; table: string; column: string };
export type RemoteConsent = { fingerprint?: string; localPlaintext?: boolean };

function invalid(): never { throw new VaultError("invalid-operation"); }
const identifier = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
export function parseTask(args: Fields): RemoteTask {
  const { itemId, action, ...extra } = args;
  if (typeof itemId !== "string") invalid();
  const keys = Object.keys(extra).sort().join(",");
  const { table, column, service } = extra;
  if ((action === "ssh-disk" || action === "db-check") && !keys) return { action };
  if (action === "ssh-service" && keys === "service" && typeof service === "string" &&
      /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(service)) return { action, service };
  if (typeof table !== "string" || !identifier.test(table)) invalid();
  if (action === "db-count" && keys === "table") return { action, table };
  if (action === "db-nulls" && keys === "column,table" && typeof column === "string" && identifier.test(column)) {
    return { action, table, column };
  }
  return invalid();
}

/** For the local activity log. The saved server and account are left out. */
export function describeTask(task: RemoteTask) {
  switch (task.action) {
    case "ssh-disk": return "SSH · Check root disk usage";
    case "ssh-service": return "SSH · Check service " + task.service;
    case "db-check": return "Database · Check connection";
    case "db-count": return "Database · Count rows in " + task.table;
    case "db-nulls": return "Database · Count missing values in " + task.table + "." + task.column;
  }
}

export function matchesKind(task: RemoteTask, kind?: string) {
  return task.action.startsWith("ssh-") ? kind === "ssh-key" || kind === "ssh-login" : kind === "database";
}

export function fingerprintValid(value: unknown): value is string {
  return typeof value === "string" && /^SHA256:[A-Za-z0-9+/]{43}$/.test(value);
}

// The local review and the transport use the exact same renderer. Identifiers
// are validated before quoting. No free-form SQL, shell, URL or target input.
export function remotePlan(raw: RemoteTask, connection: Fields) {
  const task = parseTask({ ...raw, itemId: "local" });
  const { host, port, username, engine, database, fingerprint } = connection;
  if (typeof host !== "string" || typeof port !== "number" || typeof username !== "string") invalid();
  const target = { host, port, username };
  if (task.action === "ssh-disk" || task.action === "ssh-service") {
    if (engine !== undefined || (fingerprint !== undefined && !fingerprintValid(fingerprint))) invalid();
    const command = task.action === "ssh-disk" ? "LC_ALL=C df -Pk /"
      : "systemctl is-active -- " + task.service + ".service";
    return { protocol: "ssh" as const, ...target, fingerprint, command };
  }
  if (typeof database !== "string" || (engine !== "postgresql" && engine !== "mysql" && engine !== "mariadb")) invalid();
  const local = host === "127.0.0.1" || host === "::1";
  if (engine !== "postgresql" && !local && isIP(host)) invalid();
  const quote = engine === "postgresql" ? '"' : "`";
  const name = (v: string) => quote + v + quote;
  const command = task.action === "db-count" ? "SELECT COUNT(*) AS total FROM " + name(task.table)
    : task.action === "db-nulls" ? "SELECT COUNT(*) AS total FROM " + name(task.table) + " WHERE " + name(task.column) + " IS NULL"
    : "SELECT 1 AS total";
  return { protocol: "database" as const, ...target, engine, database, local, command };
}
type Plan = ReturnType<typeof remotePlan>;

export function consentFor(plan: Plan, body: Fields): RemoteConsent {
  if (plan.protocol === "ssh") {
    const fingerprint = plan.fingerprint ?? body.fingerprint;
    if (!fingerprintValid(fingerprint) || (body.fingerprint !== undefined && body.fingerprint !== fingerprint)) invalid();
    return { fingerprint };
  }
  if (body.localPlaintext === true && !plan.local) invalid();
  return { localPlaintext: body.localPlaintext === true };
}

function metric(value: unknown) {
  if ((typeof value !== "string" && typeof value !== "number") || !/^\d{1,16}$/.test(String(value))) invalid();
  const n = Number(value);
  if (!Number.isSafeInteger(n)) invalid();
  return n;
}

function sshOutput(task: RemoteTask, text: string, code: number) {
  if (task.action === "ssh-service") {
    const status = text.trim();
    if (![0, 3].includes(code) || !["active", "inactive", "failed", "activating", "deactivating", "reloading"].includes(status)) invalid();
    return { status };
  }
  const lines = text.trim().split(/\r?\n/);
  const row = lines[1]?.trim().split(/\s+/);
  if (code !== 0 || lines.length !== 2 || !row || row.length !== 6 || row[5] !== "/") invalid();
  return { totalKiB: metric(row[1]), usedKiB: metric(row[2]), availableKiB: metric(row[3]) };
}

async function ssh(plan: Extract<Plan, {protocol:"ssh"}>, task: RemoteTask, record: Credential, pin: string, signal: AbortSignal) {
  const { default: driver } = await import("ssh2");
  signal.throwIfAborted();
  return new Promise<ReturnType<typeof sshOutput>>((resolve, reject) => {
    const client = new driver.Client();
    let settled = false;
    const finish = (result?: ReturnType<typeof sshOutput>) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      client.destroy();
      if (result && !signal.aborted) resolve(result);
      else reject(new VaultError("remote-failed"));
    };
    const abort = () => finish();
    signal.addEventListener("abort", abort, { once: true });
    client.on("error", abort).once("close", abort).once("ready", () => {
      if (settled || signal.aborted) return abort();
      client.exec(plan.command, (err, stream) => {
        if (err || settled) return abort();
        let text = "";
        stream.on("error", abort);
        stream.stderr.on("data", abort);
        stream.on("data", (chunk: Buffer) => {
          if (text.length + chunk.length > 4096) return abort();
          text += chunk.toString("utf8");
        });
        stream.once("close", (code: number) => {
          try { finish(sshOutput(task, text, code)); } catch { abort(); }
        });
        stream.end();
      });
    });
    try {
      client.connect({
        host: plan.host, port: plan.port, username: plan.username, readyTimeout: 7000,
        hostVerifier: (key: Buffer) => "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/, "") === pin,
        ...("privateKey" in record
          ? { privateKey: record.privateKey, passphrase: record.passphrase as string | undefined, authHandler: ["publickey" as const] }
          : { password: record.password, authHandler: ["password" as const] }),
      });
    } catch { abort(); }
  });
}

type DatabasePlan = Extract<Plan, {protocol:"database"}>;
async function postgresQuery(plan: DatabasePlan, password: string, plaintext: boolean, signal: AbortSignal) {
  const { default: postgres } = await import("postgres");
  signal.throwIfAborted();
  const sql = postgres({
    host: plan.host, port: plan.port, user: plan.username, password, database: plan.database,
    ssl: plaintext ? false : { rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(plan.host, cert) },
    max: 1, min: 0, connect_timeout: 6, query_timeout: 8, fetch_types: false, debug: false, onnotice: () => {},
    require_auth: plaintext ? "scram-sha-256" : "scram-sha-256,md5,password",
    connection: { application_name: "Agent Vault", default_transaction_read_only: true, statement_timeout: 7000 },
  });
  const close = () => sql.end({ timeout: 0 });
  const abort = () => { void close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const rows = await sql.unsafe(plan.command);
    return metric(rows[0]?.total);
  } finally {
    signal.removeEventListener("abort", abort);
    await close();
  }
}
async function mysqlQuery(plan: DatabasePlan, password: string, plaintext: boolean, signal: AbortSignal) {
  const { default: mysql } = await import("mysql2");
  signal.throwIfAborted();
  const client = mysql.createConnection({
    host: plan.host, port: plan.port, user: plan.username, database: plan.database, password,
    ssl: plaintext ? undefined : { rejectUnauthorized: true, verifyIdentity: true },
    connectTimeout: 6000, multipleStatements: false, flags: ["-LOCAL_FILES"], supportBigNumbers: true, bigNumberStrings: true,
  });
  const abort = () => client.destroy();
  client.on("error", abort);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const db = client.promise();
    await db.query("START TRANSACTION READ ONLY");
    signal.throwIfAborted();
    const [rows] = await db.query({ sql: plan.command, timeout: 7000 });
    if (!Array.isArray(rows)) invalid();
    return metric((rows[0] as {total?: unknown})?.total);
  } finally {
    signal.removeEventListener("abort", abort);
    client.destroy();
  }
}

async function execute(task: RemoteTask, record: Credential, consent: RemoteConsent, signal: AbortSignal) {
  const plan = remotePlan(task, record.connection);
  const approved = consentFor(plan, consent);
  signal.throwIfAborted();
  if (plan.protocol === "ssh") return ssh(plan, task, record, approved.fingerprint!, signal);
  if (!("password" in record) || !record.password) invalid();
  const count = await (plan.engine === "postgresql" ? postgresQuery : mysqlQuery)(
    plan, record.password, !!approved.localPlaintext, signal);
  signal.throwIfAborted();
  if (task.action === "db-check") {
    if (count !== 1) invalid();
    return { connected: true };
  }
  return { count };
}

/** TLS outcomes the user can act on. Only these fixed codes leave this file.
 * Driver messages can name hosts, accounts or certificates. */
function tlsFailure(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "SSL_NOT_SUPPORTED" || code === "HANDSHAKE_NO_SSL_SUPPORT") return "database-tls-missing";
  if (code === "HANDSHAKE_SSL_ERROR" || (typeof code === "string" && untrusted.test(code))) return "database-tls-untrusted";
}
const untrusted = /^(ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_\w+|CERT_\w+)$/;

export async function runRemote(task: RemoteTask, record: Credential, consent: RemoteConsent, signal: AbortSignal) {
  // Closing the socket on cancellation may leave the driver's query pending.
  // Settle the caller independently and never forward driver diagnostics.
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new VaultError("remote-failed"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([execute(task, record, consent, signal), cancelled]);
  } catch (error) {
    throw new VaultError((!signal.aborted && tlsFailure(error)) || "remote-failed");
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
