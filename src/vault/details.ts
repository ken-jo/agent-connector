/** Local annotations. Suggestions are accepted on input, never returned over MCP. */
export interface KeyDetails {
  kind: "api-key" | "pat" | "token" | "ssh-login" | "ssh-key" | "account" | "database";
  expiresOn?: string;
  tags: string[];
  scopes: string[];
}

export const kindLabels: Record<KeyDetails["kind"], string> = {
  "api-key": "API key", pat: "Personal access token", token: "Access token", "ssh-login": "SSH login",
  "ssh-key": "SSH private key", account: "Account login", database: "Database",
};

export function expired(details?: KeyDetails) {
  return !!details?.expiresOn && details.expiresOn <= new Date().toISOString().slice(0, 10);
}

function labels(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 12 && value.every(label =>
    typeof label === "string" && /^[\p{L}\p{N}_.:/@*+-]{1,48}$/u.test(label));
}

export function validDetails(data: unknown): data is KeyDetails {
  if (!data || typeof data !== "object") return false;
  const { kind, expiresOn, tags, scopes } = data as KeyDetails;
  if (expiresOn !== undefined) {
    if (typeof expiresOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return false;
    const date = new Date(expiresOn);
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== expiresOn) return false;
  }
  return ["api-key", "pat", "token", "ssh-login", "ssh-key", "account", "database"].includes(kind) &&
    labels(tags) && labels(scopes) && Object.keys(data).every(k => ["kind","expiresOn","tags","scopes"].includes(k));
}
