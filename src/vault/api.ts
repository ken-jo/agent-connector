/**
 * Approved HTTPS requests for any service. The user binds a key to one address
 * and one way of sending it. An agent may only propose a request inside that
 * address, and it never supplies or receives the key.
 */
import { McpError } from "../sdk/stdio.js";
import { VaultError } from "./protection.js";

export interface ApiAccess {
  /** Normalized HTTPS origin with an optional path prefix. No trailing slash. */
  url: string;
  auth: "bearer" | "header" | "query" | "basic";
  /** Header name, query parameter or, for basic, the username. */
  name?: string;
  /** Text before the key in a custom header, such as Token. */
  prefix?: string;
}
export interface ApiCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Fields, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
const token = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// Routing and framing belong to the transport. Cookies are ambient authority.
const reserved = /^(?:host|connection|content-length|transfer-encoding|te|trailer|upgrade|expect|keep-alive|via|forwarded|cookie2?|set-cookie|origin|referer|(?:proxy|sec|x-forwarded|x-http-method)-?.*|x-method-override|x-original-.*|x-rewrite-.*)$/i;
const unseen = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const MAX_BODY = 16_384;
const MAX_READ = 1024 * 1024;
const MAX_REPLY = 65_536;

export const apiSchema = {
  type: "object", additionalProperties: false, required: ["url", "auth"],
  description: "Where this key may be sent, for the user to check. Use the base address from the service's official documentation.",
  properties: {
    url: { type: "string", maxLength: 512, description: "HTTPS base address, for example https://api.github.com" },
    auth: { type: "string", enum: ["bearer", "header", "query", "basic"] },
    name: { type: "string", maxLength: 128, description: "Header name, query parameter or basic username." },
    prefix: { type: "string", maxLength: 32, description: "Text before the key in a custom header, for example Token." },
  },
};

function secureUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 4096 || !/^https:\/\/[^/\\?#@]+(?:[/?]|$)/i.test(value)
    || /[\s\\#]/.test(value) || unseen.test(value)) return;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? url : undefined;
  } catch { return; }
}

export function parseApi(data: unknown): ApiAccess {
  const invalid = (): never => { throw new VaultError("invalid-api"); };
  if (!record(data) || !only(data, ["url", "auth", "name", "prefix"])) return invalid();
  const { auth, name, prefix } = data;
  const url = secureUrl(data.url);
  if (!url || url.search || (data.url as string).includes("?") || url.href.length > 512) return invalid();
  const base = url.origin + url.pathname.replace(/\/+$/, "");
  if (auth === "bearer") return name === undefined && prefix === undefined ? { url: base, auth } : invalid();
  if (auth === "basic") {
    if (prefix !== undefined || (name !== undefined && (typeof name !== "string" || !/^[\x21-\x39\x3b-\x7e]{1,128}$/.test(name)))) return invalid();
    return { url: base, auth, ...(name ? { name } : {}) };
  }
  if ((auth !== "header" && auth !== "query") || typeof name !== "string" || !token.test(name)) return invalid();
  if (auth === "query") return prefix === undefined ? { url: base, auth, name } : invalid();
  if (reserved.test(name) || (prefix !== undefined && (typeof prefix !== "string" || !/^[\x21-\x7e]{1,32}$/.test(prefix)))) return invalid();
  return { url: base, auth, name, ...(prefix ? { prefix } : {}) };
}

export function validApi(data: unknown): data is ApiAccess {
  try { return JSON.stringify(parseApi(data)) === JSON.stringify(data); } catch { return false; }
}

/** Shown in the approval window. The key itself stays in the native store. */
export function sendsKeyAs({ auth, name, prefix }: ApiAccess) {
  if (auth === "bearer") return "Authorization: Bearer ••••";
  if (auth === "basic") return "Authorization: Basic (" + (name ? "username " + name : "key as username") + ")";
  return auth === "query" ? "Query parameter " + name + "=••••" : name + ": " + (prefix ? prefix + " " : "") + "••••";
}

// Some servers decode a path again after routing. A dot segment hidden behind
// any number of encodings must not leave the approved path.
function climbs(path: string) {
  for (let i = 0, value = path; i < 5; i++) {
    if (/(?:^|[/\\])\.\.?(?:[/\\;]|$)/.test(value)) return true;
    let next: string;
    try { next = decodeURIComponent(value); } catch { return i > 0; }
    if (next === value) return false;
    value = next;
  }
  return true;
}

/** Validate an agent's proposal. The result is shown and sent unchanged. */
export function apiRequest(api: ApiAccess, args: Fields): ApiCall {
  // Reasons name only what the agent sent and the address it was already given.
  const invalid = (reason: string): never => { throw new McpError("Request not accepted: " + reason); };
  if (!only(args, ["method", "url", "headers", "body"])) return invalid("only method, url, headers and body are accepted.");
  const { method = "GET", headers: given = {}, body } = args;
  if (typeof method !== "string" || !methods.includes(method)) return invalid("use GET, HEAD, POST, PUT, PATCH or DELETE.");
  const url = secureUrl(args.url);
  const base = new URL(api.url);
  const prefix = base.pathname.replace(/\/+$/, "");
  const raw = typeof args.url === "string" ? args.url.replace(/^https:\/\/[^/?]*/i, "").split("?")[0]! : "";
  if (!url || url.origin !== base.origin || climbs(raw) || !(url.pathname === prefix || url.pathname.startsWith(prefix + "/"))) {
    return invalid("use a full URL under " + api.url + ". The user can change this address in Vault.");
  }
  if (api.auth === "query" && [...url.searchParams.keys()].some(k => k.toLowerCase() === api.name!.toLowerCase())) {
    return invalid("Vault adds the key parameter itself.");
  }
  if (!record(given) || Object.keys(given).length > 12) return invalid("headers must be an object with up to 12 text values.");
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    const name = key.toLowerCase();
    if (!token.test(key) || reserved.test(key) || name === "authorization" || Object.hasOwn(headers, name)
      || (api.auth === "header" && name === api.name!.toLowerCase())
      || typeof value !== "string" || !/^[\x20-\x7e]{1,512}$/.test(value)) return invalid("a header is not allowed. Vault adds the key itself.");
    headers[name] = value;
  }
  if (body === undefined) return { method, url: url.href, headers };
  if (method === "GET" || method === "HEAD") return invalid("this method cannot have a body.");
  if (typeof body !== "string" || body.length > MAX_BODY || unseen.test(body.replace(/[\n\r\t]/g, ""))) {
    return invalid("body must be text up to 16 KB without hidden characters. Escape them in JSON if needed.");
  }
  if (!headers["content-type"]) {
    let json = true;
    try { JSON.parse(body); } catch { json = false; }
    headers["content-type"] = json ? "application/json" : "text/plain; charset=utf-8";
  }
  return { method, url: url.href, headers, body };
}

const hex = (n: number, width = 2) => [...n.toString(16).padStart(width, "0")]
  .map(c => /[a-f]/.test(c) ? "[" + c + c.toUpperCase() + "]" : c).join("");
const literal = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const entities: Record<string, string> = { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "apos" };

/** Match each character in any common escaping, even when a reply mixes them. */
function anyEscaping(key: string) {
  return [...key].map(c => {
    const units = Array.from({ length: c.length }, (_, i) => "\\\\{1,4}u" + hex(c.charCodeAt(i), 4)).join("");
    const bytes = [...Buffer.from(c)].map(b => "%(?:25){0,2}" + hex(b)).join("");
    const code = c.codePointAt(0)!;
    return "(?:\\\\{0,4}" + literal(c) + "|" + units + "|" + bytes + "|&#(?:0*" + code + "|[xX]0*" + hex(code, 1) + ");"
      + (entities[c] ? "|&" + entities[c] + ";" : "") + (c === " " ? "|\\+" : "") + (code < 256 ? "|\\\\{1,4}x" + hex(code) : "") + ")";
  }).join("");
}

/** Remove the key from a reply. A service may echo it back in its own encoding. */
export function redact(text: string, key: string) {
  const bytes = Buffer.from(key);
  const patterns = [anyEscaping(key), [...bytes].map(b => hex(b)).join("")];
  // The key can start at any of three positions in a longer Base64 value.
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64").replace(/=+$/, "");
    const complete = Math.floor((offset + bytes.length) * 8 / 6);
    const inner = encoded.slice(Math.ceil(offset * 8 / 6), complete);
    if (inner.length < 6) continue;
    patterns.push([...inner].map(c => c === "+" ? "(?:\\+|-|%2[bB])" : c === "/" ? "(?:\\\\{0,4}\\/|_|%2[fF])" : c).join("") + "[A-Za-z0-9+/_-]?(?:=|%3[dD]){0,2}");
  }
  return patterns.reduce((value, pattern) => value.replace(new RegExp(pattern, "g"), "[redacted]"), text);
}

async function readReply(response: Response) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!response.body) return { bytes: Buffer.alloc(0), partial: false };
  const reader = response.body.getReader();
  try {
    while (size < MAX_READ) {
      const { done, value } = await reader.read();
      if (done) return { bytes: Buffer.concat(chunks), partial: false };
      chunks.push(value);
      size += value.byteLength;
    }
    return { bytes: Buffer.concat(chunks).subarray(0, MAX_READ), partial: true };
  } finally { await reader.cancel().catch(() => {}); }
}

export async function runApi(api: ApiAccess, call: ApiCall, key: string, send: typeof fetch, signal: AbortSignal) {
  try {
    const url = new URL(call.url);
    const headers = new Headers({ "user-agent": "agent-vault", ...call.headers });
    if (api.auth === "bearer") headers.set("authorization", "Bearer " + key);
    else if (api.auth === "basic") {
      headers.set("authorization", "Basic " + Buffer.from(api.name ? api.name + ":" + key : key + ":").toString("base64"));
    } else if (api.auth === "header") headers.set(api.name!, (api.prefix ? api.prefix + " " : "") + key);
    else url.search += (url.search ? "&" : "?") + encodeURIComponent(api.name!) + "=" + encodeURIComponent(key);
    signal.throwIfAborted();
    // A redirect is reported, never followed. It could name another service.
    const response = await send(url.href, { method: call.method, headers, body: call.body, redirect: "manual", signal });
    const { bytes, partial } = await readReply(response);
    const type = response.headers.get("content-type");
    const about = { status: response.status, ...(type ? { contentType: redact(type, key).slice(0, 128) } : {}) };
    let text: string;
    try {
      // A cut-off reply can end inside a character.
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: partial });
      if (text.includes("\0")) throw new Error();
    } catch { return { ...about, omitted: "binary" }; }
    const clean = redact(text, key);
    return {
      ...about, body: clean.slice(0, MAX_REPLY),
      ...(clean !== text ? { redacted: true } : {}),
      ...(partial || clean.length > MAX_REPLY ? { truncated: true } : {}),
    };
  } catch {
    // Transport exceptions can contain the credential or the full URL.
    throw new VaultError("provider-error");
  }
}

export const apiHost = (api: ApiAccess) => new URL(api.url).host;

/** The approved address as shown in the activity log. */
export const describeScope = (api: ApiAccess) => "GET under " + api.url.slice("https://".length);

/** For the activity log: where and what, without values that may be private. */
export function describeCall({ method, url }: Pick<ApiCall, "method" | "url">) {
  const { host, pathname, search } = new URL(url);
  // Webhook and invitation addresses carry secrets in long path segments.
  const path = pathname.split("/").map(part => part.length >= 20 && /\d/.test(part) && /[a-z]/i.test(part) ? "…" : part).join("/");
  return method + " " + host + path + (search ? "?…" : "");
}
