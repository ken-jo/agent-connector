import { createHmac } from "node:crypto";
import { VaultError } from "./protection.js";

// RFC 6238 and https://github.com/google/google-authenticator/wiki/Key-Uri-Format
// Retain only the parameters required for generation. Never persist labels,
// QR contents or account identifiers parsed from a provisioning URI.
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function invalid(): never { throw new VaultError("invalid-authenticator"); }

function decode(input: string) {
  const clean = input.replace(/[ -]/g, "").toUpperCase();
  const key = clean.replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,256}$/.test(key) || ![0, 2, 4, 5, 7].includes(key.length % 8)
    || (key !== clean && clean !== key.padEnd(Math.ceil(key.length / 8) * 8, "="))) invalid();
  const bytes = Buffer.alloc(Math.floor(key.length * 5 / 8));
  let acc = 0, bits = 0, offset = 0;
  for (const c of key) {
    acc = (acc << 5) | alphabet.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = acc >> bits;
      acc &= (1 << bits) - 1;
    }
  }
  if (acc) { bytes.fill(0); invalid(); }
  return { bytes, key };
}

function parameters(value: string) {
  if (typeof value !== "string" || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) invalid();
  let secret = value.trim(), algorithm = "SHA1", digits = "6", period = "30";
  if (/^otpauth:/i.test(secret)) {
    let uri: URL;
    try { uri = new URL(secret); } catch { invalid(); }
    if (uri.host !== "totp" || uri.username || uri.password || uri.hash || uri.pathname.length < 2) invalid();
    const p = uri.searchParams;
    for (const field of p.keys()) {
      if (!["issuer", "secret", "algorithm", "digits", "period"].includes(field) || p.getAll(field).length !== 1) invalid();
    }
    secret = p.get("secret") ?? "";
    algorithm = (p.get("algorithm") ?? algorithm).toUpperCase();
    digits = p.get("digits") ?? digits;
    period = p.get("period") ?? period;
  }
  if (!["SHA1", "SHA256", "SHA512"].includes(algorithm) || !["6", "8"].includes(digits)
    || !/^[1-9]\d{0,2}$/.test(period) || +period < 15 || +period > 120) invalid();
  return { ...decode(secret), algorithm, digits: +digits, period: +period };
}

export function normalizeSetup(input: string, alias: string) {
  const { bytes, key, algorithm, digits, period } = parameters(input);
  bytes.fill(0);
  if (/otpauth:|secret=/i.test(alias) || alias.normalize("NFKC").toUpperCase().replace(/[\s-]/g, "").includes(key)) invalid();
  return `otpauth://totp/local?secret=${key}&algorithm=${algorithm}&digits=${digits}&period=${period}`;
}

export function currentCode(setup: string, now = Date.now()) {
  const { bytes, algorithm, digits, period } = parameters(setup);
  const step = Math.floor(now / (period * 1000));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  try {
    const mac = createHmac(algorithm, bytes).update(counter).digest();
    const number = mac.readUInt32BE(mac[mac.length - 1]! & 15) & 0x7fffffff;
    mac.fill(0);
    return { code: String(number % (10 ** digits)).padStart(digits, "0"), expiresAt: (step + 1) * period * 1000, period };
  } finally {
    bytes.fill(0);
  }
}
