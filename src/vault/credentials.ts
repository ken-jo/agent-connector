import { isIP } from "node:net";
import { apiSchema, parseApi } from "./api.js";
import { validDetails, type KeyDetails } from "./details.js";
import { VaultError } from "./protection.js";
import { validPrograms } from "./programs.js";

const fingerprintValid = (value: unknown) => typeof value === "string" && /^SHA256:[A-Za-z0-9+/]{43}$/.test(value);
const engines = ["postgresql", "mysql", "mariadb", "sqlserver", "mongodb", "redis", "oracle", "other"];
const text = (maxLength: number) => ({ type: "string", maxLength, minLength: 1 });
export const prefillSchema = {
  type: "object", additionalProperties: false, required: ["kind"],
  description: "Editable suggestions for the local form. Only use non-sensitive values already supplied by the user. Omit unknown fields. Never include secrets.",
  properties: {
    kind: { type: "string", enum: ["api-key", "pat", "token", "ssh-login", "ssh-key", "account", "database"] },
    host: text(253), port: { type: "integer", minimum: 1, maximum: 65535 }, username: text(128),
    url: { ...text(512), description: "HTTP(S) URL without credentials, query or fragment." },
    engine: { type: "string", enum: engines }, database: text(128),
    api: apiSchema,
    programs: { type: "array", items: text(64), maxItems: 12, description: "The only programs that should use this credential, for example [\"psql\"]. Names without paths or arguments." },
    expiresOn: { type: "string", format: "date" },
    tags: { type: "array", items: text(48), maxItems: 12 },
    scopes: { type: "array", items: text(48), maxItems: 12 },
  },
};
type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
function invalid(): never { throw new VaultError("invalid-credential"); }
const fields = {
  "ssh-login": ["host", "port", "username"],
  "ssh-key": ["host", "port", "username"],
  account: ["url", "username"],
  database: ["engine", "host", "port", "username", "database"],
};
export function isLogin(kind?: string): kind is keyof typeof fields {
  return typeof kind === "string" && Object.hasOwn(fields, kind);
}

function connection(kind: string, data: unknown, partial: boolean) {
  if (!record(data)) invalid();
  const allowed = isLogin(kind) ? fields[kind] : [];
  if (!partial && allowed.some(k => !Object.hasOwn(data, k))) invalid();
  for (const [key, v] of Object.entries(data)) {
    // The trust anchor may only be supplied in the private local editor.
    if (!partial && key === "fingerprint" && (kind === "ssh-key" || kind === "ssh-login") && fingerprintValid(v)) continue;
    if (!allowed.includes(key)) invalid();
    if (key === "port") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 65535) invalid();
      continue;
    }
    const max = key === "url" ? 512 : key === "host" ? 253 : 128;
    if (typeof v !== "string" || !v || v.length > max || v !== v.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)) invalid();
    if (key === "host" && !isIP(v) && !v.split(".").every(s => /^[\p{L}\p{N}_][\p{L}\p{N}_-]{0,62}$/u.test(s))) invalid();
    if (key === "engine" && !engines.includes(v)) invalid();
    if (key === "url") {
      let url: URL;
      try { url = new URL(v); } catch { invalid(); }
      if (!/^https?:\/\//i.test(v) || /[?#\\\s]/.test(v) || url.username || url.password || !url.hostname) invalid();
    }
  }
  return data;
}

export function validatePrefill(data: unknown, provider: string) {
  if (!record(data)) invalid();
  const { kind, expiresOn, tags = [], scopes = [], api, programs = [], ...suggestions } = data;
  if (typeof kind !== "string" || !validDetails({ kind, tags, scopes, expiresOn })) invalid();
  if (!validPrograms(programs)) invalid();
  if (isLogin(kind) && provider !== "generic") invalid();
  if (api !== undefined) {
    if (isLogin(kind) || provider !== "generic") invalid();
    parseApi(api);
  }
  connection(kind, suggestions, true);
  return structuredClone(data);
}

// Contact fields live with the secret in the OS store. Only an allowlisted
// connection projection can be returned to the unlocked local editor.
export function credentialRecord(details: KeyDetails, value: unknown, alias: string) {
  if (!isLogin(details.kind) || !record(value)) invalid();
  const key = details.kind === "ssh-key";
  const allowed = key ? ["connection", "privateKey", "passphrase"] : ["connection", "password"];
  if (Object.keys(value).some(k => !allowed.includes(k))) invalid();
  const profile = connection(details.kind, value.connection, false);
  const secret = key ? value.privateKey : value.password;
  if (typeof secret !== "string" || !secret.trim() || secret.includes("\0") || secret.length > (key ? 16384 : 2048)) invalid();
  if (key) {
    if (!/^-----BEGIN ((?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY)-----\r?\n[\s\S]+\r?\n-----END \1-----$/.test(secret.trim())) invalid();
    if (value.passphrase !== undefined && (typeof value.passphrase !== "string" || value.passphrase.length > 2048 || /[\r\n\0]/.test(value.passphrase))) invalid();
  } else if (/[\r\n]/.test(secret)) invalid();
  const labels = [alias, ...details.tags, ...details.scopes, ...Object.values(profile).map(String)];
  for (const part of [secret, value.passphrase]) {
    if (typeof part === "string" && part && labels.some(v => v === part || (part.length >= 8 && v.includes(part)))) invalid();
  }
  return { connection: profile, ...(key ? { privateKey: secret, passphrase: value.passphrase } : { password: secret }) };
}

// ASCII segments fit Windows generic credentials and macOS security's stdin.
export const maxParts = 48;
export function encodeCredential(details: KeyDetails, value: unknown, alias: string) {
  const json = JSON.stringify(credentialRecord(details, value, alias));
  const chunks = Buffer.from(json).toString("base64").match(/.{1,1024}/g)!;
  if (chunks.length > maxParts) invalid();
  return chunks;
}
export function readCredential(details: KeyDetails, encoded: string, alias: string) {
  try {
    // Labels may have changed since the record was written.
    return credentialRecord({ kind: details.kind, tags: [], scopes: [] },
      JSON.parse(Buffer.from(encoded, "base64").toString("utf8")), alias);
  } catch { throw new VaultError("invalid-credential"); }
}
