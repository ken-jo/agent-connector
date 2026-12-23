import { VaultError } from "./protection.js";

type SearchRow = { title: string; url: string };
type SearchOperation = {
  label: string;
  endpoint: `https://${string}`;
  request(query: string, key: string): Pick<RequestInit, "method" | "headers" | "body">;
  results(data: unknown): SearchRow[];
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// A built-in action fixes the endpoint, authentication header and allowed
// response fields. Keys for any other service use the address set by the user
// and an individually reviewed request. See api.ts.
const braveSearch: SearchOperation = {
  label: "Web search",
  endpoint: "https://api.search.brave.com/res/v1/web/search",
  request: (query, key) => ({
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-Subscription-Token": key },
    body: JSON.stringify({ q: query, count: 5 }),
  }),
  results(data) {
    if (!record(data)) throw new VaultError("provider-error");
    if (data.web === undefined) return [];
    if (!record(data.web) || !Array.isArray(data.web.results)) throw new VaultError("provider-error");
    return data.web.results.slice(0, 5).flatMap(row => {
      if (!record(row) || typeof row.title !== "string" || typeof row.url !== "string"
        || !/^https?:\/\//.test(row.url)) return [];
      return [{ title: row.title, url: row.url }];
    });
  },
};

// A generic key has no built-in operation. Without an approved address it has
// no transport, including when its alias is shared with a session.
const providers = {
  generic: { label: "Any service", search: null },
  "brave-search": { label: "Brave Search", search: braveSearch },
  totp: { label: "Authenticator", search: null },
} satisfies Record<string, { label: string; search: SearchOperation | null }>;

export type ProviderId = keyof typeof providers;
// Provisioning a second factor is exclusively a local account operation.
export const providerIds = Object.freeze(["generic", "brave-search"] as const);
export const isProvider = (id: unknown): id is ProviderId =>
  typeof id === "string" && Object.hasOwn(providers, id);
export const providerLabel = (id: ProviderId) => providers[id].label;

/** The approval window names the very same endpoint used by the transport. */
export function operationFor(id: ProviderId) {
  const operation = providers[id].search;
  return operation ? { id: "web-search", label: operation.label, destination: new URL(operation.endpoint).host } : undefined;
}

/** Bound the decoded response, including chunked or compressed replies. */
async function readResults(response: Response): Promise<unknown> {
  if (!response.body) throw new VaultError("provider-error");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remaining = 1024 * 1024;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      remaining -= value.byteLength;
      if (remaining < 0) throw new VaultError("provider-error");
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function runSearch(id: ProviderId, query: string, key: string, send: typeof fetch, signal: AbortSignal) {
  const operation = providers[id].search;
  if (!operation || signal.aborted) throw new VaultError("not-available");
  try {
    const response = await send(operation.endpoint, {
      ...operation.request(query, key),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw new VaultError("provider-error");
    }
    const rows = operation.results(await readResults(response));
    const results = rows.map(({ title, url }) => {
      // Inspect decoded fields before truncation or JSON escaping.
      if (title.includes(key) || url.includes(key)) throw new VaultError("provider-error");
      return { title: title.slice(0, 240), url: url.slice(0, 2048) };
    });
    return { results };
  } catch {
    // Transport exceptions and provider response bodies can contain credentials.
    throw new VaultError("provider-error");
  }
}
