import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isProvider, operationFor, providerIds } from "../../src/vault/providers.js";
import { VaultRequests } from "../../src/vault/requests.js";
import { VaultStore } from "../../src/vault/store.js";

const fixture = 'synthetic-"value"';
let root: string;
let store: VaultStore;
let agent: VaultRequests;
const send = vi.fn<typeof fetch>();
const lookup = vi.fn();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-vault-provider-"));
  const accounts = new Map<string, string>();
  lookup.mockClear();
  send.mockReset();
  store = new VaultStore(root, { platform: "linux", exec(_bin, args, opts) {
    const id = args.at(-1)!;
    if (args[0] === "store") accounts.set(id, opts.input!);
    if (args[0] === "lookup") lookup();
    return { status: 0, stdout: args[0] === "lookup" ? accounts.get(id)! : "", stderr: "" };
  } });
  agent = new VaultRequests(store, async () => {}, send);
});

afterEach(() => {
  agent.close();
  rmSync(root, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>, signal = new AbortController().signal) {
  return agent.tools().find(tool => tool.name === name)!.run(args, { signal });
}

async function request() {
  const item = store.create("Search", "brave-search", fixture);
  store.grant(item.id, agent.caller);
  const { requestId } = await call("vault_request_access", { itemId: item.id, query: "approved query" }) as { requestId: string };
  return { requestId };
}

it("keeps storage-only items non-executable even when their alias is shared", async () => {
  expect(providerIds).toEqual(["generic", "brave-search"]);
  expect(operationFor("generic")).toBeUndefined();
  expect(isProvider("toString")).toBe(false);
  const item = store.create("Archive", "generic", fixture);
  store.grant(item.id, agent.caller);
  await expect(call("vault_request_access", { itemId: item.id, query: "sample" })).rejects.toThrow("not-available");
  expect(agent.pending()).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("reviews and executes the same operation, destination and query exactly once", async () => {
  const access = await request();
  const review = agent.pending()[0]!;
  expect(review.operation).toEqual({ id: "web-search", label: "Web search", destination: "api.search.brave.com" });
  expect(review.query).toBe("approved query");
  // Local presentation data is a copy, never the executable approval.
  review.query = "edited";
  agent.decide(access.requestId, true);
  send.mockResolvedValueOnce(Response.json({ web: { results: [
    { title: "Example", url: "https://example.org", privateField: fixture },
    { title: "Invalid", url: "file:///example" },
  ] } }));
  const [first, second] = await Promise.allSettled([call("vault_run_action", access), call("vault_run_action", access)]);
  expect(first).toEqual({ status: "fulfilled", value: { results: [{ title: "Example", url: "https://example.org" }] } });
  expect(second.status).toBe("rejected");
  expect(send).toHaveBeenCalledOnce();
  const [url, init] = send.mock.calls[0]!;
  expect(new URL(String(url)).host).toBe(review.operation?.destination);
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(JSON.parse(String(init?.body))).toEqual({ q: "approved query", count: 5 });
  expect(lookup).toHaveBeenCalledOnce();
});

it.each(["title", "url", "transport", "http", "oversized", "malformed"] as const)(
  "withholds private provider data on %s failure and consumes the approval", async where => {
    const access = await request();
    agent.decide(access.requestId, true);
    if (where === "transport") send.mockRejectedValueOnce(new Error(fixture));
    else if (where === "http") send.mockResolvedValueOnce(new Response(fixture, { status: 429 }));
    else if (where === "oversized") send.mockResolvedValueOnce(Response.json({ padding: "a".repeat(1024 * 1024) }));
    else if (where === "malformed") send.mockResolvedValueOnce(new Response(fixture));
    else send.mockResolvedValueOnce(Response.json({ web: { results: [
      { title: "Example", url: "https://example.org", [where]: "https://example.org/" + fixture },
    ] } }));
    const failure = await call("vault_run_action", access).catch(error => error);
    expect(failure.message).toMatch(/^Action could not complete\./);
    expect(failure.message).not.toContain(fixture);
    expect(await call("vault_request_status", access)).toEqual({ state: "failed" });
    await expect(call("vault_run_action", access)).rejects.toThrow("invalid-request");
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify(store.activity())).not.toContain(JSON.stringify(fixture).slice(1, -1));
  },
);

it("consumes a cancelled action without reading the key or sending a request", async () => {
  const access = await request();
  agent.decide(access.requestId, true);
  await expect(call("vault_run_action", access, AbortSignal.abort())).rejects.toThrow("Action could not complete");
  await expect(call("vault_run_action", access)).rejects.toThrow("invalid-request");
  expect(lookup).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("refuses the default transport before key lookup when the host disabled TLS checks", async () => {
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  vi.stubGlobal("fetch", send);
  try {
    agent.close();
    agent = new VaultRequests(store, async () => {});
    const access = await request();
    agent.decide(access.requestId, true);
    await expect(call("vault_run_action", access)).rejects.toThrow("requires TLS verification");
    await expect(call("vault_run_action", access)).rejects.toThrow("invalid-request");
    expect(lookup).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
