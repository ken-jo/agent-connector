import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, parseApi, redact } from "../../src/vault/api.js";
import { editVault, VaultRequests } from "../../src/vault/requests.js";
import { McpError } from "../../src/sdk/stdio.js";
import { VaultStore } from "../../src/vault/store.js";

const secret = 'k3y/Value+with="odd"&chars';
const details = { kind: "api-key", tags: [], scopes: [] };
const github = { url: "https://api.example.test/v1", auth: "bearer" };
let root: string;
let store: VaultStore;
let agent: VaultRequests;
const send = vi.fn<typeof fetch>();
const lookup = vi.fn();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-vault-api-"));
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

type Args = Record<string, unknown>;
const call = async (name: string, args: Args) =>
  await agent.tools().find(tool => tool.name === name)!.run(args, { signal: new AbortController().signal }) as Args;
function shared(api: unknown = github, value = secret) {
  const item = store.create("Service", "generic", value, details, api);
  store.grant(item.id, agent.caller);
  return item.id;
}
async function approved(itemId: string, args: Args) {
  const { requestId } = await call("vault_request_api", { itemId, ...args });
  agent.decide(requestId, true);
  return { requestId };
}
const sent = () => {
  const [url, init] = send.mock.calls[0]!;
  return { url: String(url), init: init!, headers: new Headers(init!.headers) };
};

describe("approved address", () => {
  it.each([
    [github, github],
    [{ url: "https://API.example.test:443/v1/", auth: "bearer" }, github],
    [{ url: "https://api.example.test", auth: "header", name: "X-Api-Key" }, { url: "https://api.example.test", auth: "header", name: "X-Api-Key" }],
    [{ url: "https://api.example.test", auth: "header", name: "Authorization", prefix: "Token" }, { url: "https://api.example.test", auth: "header", name: "Authorization", prefix: "Token" }],
    [{ url: "https://api.example.test", auth: "query", name: "api_key" }, { url: "https://api.example.test", auth: "query", name: "api_key" }],
    [{ url: "https://api.example.test", auth: "basic", name: "demo@example.test" }, { url: "https://api.example.test", auth: "basic", name: "demo@example.test" }],
    [{ url: "https://api.example.test", auth: "basic" }, { url: "https://api.example.test", auth: "basic" }],
  ])("accepts and normalizes %j", (input, output) => expect(parseApi(input)).toEqual(output));

  it.each([
    null, "https://api.example.test", { url: "http://api.example.test", auth: "bearer" },
    { url: "https://user:pass@api.example.test", auth: "bearer" }, { url: "https://api.example.test/?a=1", auth: "bearer" },
    { url: "https://api.example.test/#a", auth: "bearer" }, { url: "https://api.example.test\\@evil.test", auth: "bearer" },
    { url: "https://api.example.test", auth: "cookie" }, { url: "https://api.example.test", auth: "header" },
    { url: "https://api.example.test", auth: "header", name: "Host" }, { url: "https://api.example.test", auth: "header", name: "X Key" },
    { url: "https://api.example.test", auth: "header", name: "X-Key", prefix: "a\r\nb" },
    { url: "https://api.example.test", auth: "query" }, { url: "https://api.example.test", auth: "bearer", name: "x" },
    { url: "https://api.example.test", auth: "basic", name: "a:b" }, { url: "https://api.example.test", auth: "bearer", extra: 1 },
  ])("refuses %j", input => expect(() => parseApi(input)).toThrow("invalid-api"));
});

describe("requested URL", () => {
  const url = (value: string, api: unknown = github) => apiRequest(parseApi(api), { url: value }).url;
  it("stays inside the approved origin and path", () => {
    expect(url("https://api.example.test/v1/users?page=2")).toBe("https://api.example.test/v1/users?page=2");
    expect(url("https://api.example.test/v1")).toBe("https://api.example.test/v1");
    expect(url("https://api.example.test/v1/projects/a%2Fb")).toBe("https://api.example.test/v1/projects/a%2Fb");
  });
  it.each([
    "https://evil.test/v1/users", "https://api.example.test.evil.test/v1", "https://api.example.test@evil.test/v1",
    "https://api.example.test:8443/v1", "http://api.example.test/v1", "https://api.example.test/v10", "https://api.example.test/admin",
    "https://api.example.test/v1/../admin", "https://api.example.test/v1/%2e%2e/admin", "https://api.example.test/v1/..%2fadmin",
    "https://api.example.test/v1/%252e%252e%252fadmin", "https://a:b@api.example.test/v1", "https://api.example.test/v1#x", "/v1/users", "", 7,
  ])("refuses %s", value => expect(() => url(value as string)).toThrow());
  it("cannot replace the credential parameter", () => {
    const api = { url: "https://api.example.test", auth: "query", name: "api_key" };
    expect(() => url("https://api.example.test/a?API_KEY=x", api)).toThrow();
    expect(() => url("https://api.example.test/a?api%5Fkey=x", api)).toThrow();
  });
  it.each([
    { method: "TRACE" }, { method: "get " }, { method: "GET", body: "x" }, { headers: { Authorization: "x" } }, { headers: { Cookie: "x" } },
    { headers: { Host: "evil.test" } }, { headers: { "X-HTTP-Method-Override": "DELETE" } }, { headers: { Accept: "a\r\nX: y" } },
    { headers: { "Proxy-Authorization": "x" } }, { method: "POST", body: "hidden\u202e" }, { method: "POST", body: "x".repeat(16385) },
    { headers: [] }, { command: "x" },
  ])("refuses %j", extra => {
    expect(() => apiRequest(parseApi(github), { url: "https://api.example.test/v1/a", ...extra })).toThrow();
  });
});

it("runs one approved request to any service exactly as reviewed", async () => {
  const id = shared();
  const { requestId } = await call("vault_request_api", { itemId: id, method: "POST", url: "https://api.example.test/v1/issues?draft=1",
    headers: { Accept: "application/json", "X-Version": "2026-01-01" }, body: '{"title":"Hello"}' });
  const access = { requestId };
  await expect(call("vault_run_action", access)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const review = agent.pending()[0]!;
  expect(review.http).toEqual({ method: "POST", url: "https://api.example.test/v1/issues?draft=1", body: '{"title":"Hello"}',
    headers: { accept: "application/json", "x-version": "2026-01-01", "content-type": "application/json" } });
  expect(review.sendsKeyAs).toBe("Authorization: Bearer ••••");
  // Local presentation data is a copy, never the executable approval.
  review.http!.url = "https://evil.test/";
  agent.decide(access.requestId, true);
  send.mockResolvedValueOnce(Response.json({ id: 12345678901234567890n.toString(), ok: true }, { status: 201 }));
  const [first, second] = await Promise.allSettled([call("vault_run_action", access), call("vault_run_action", access)]);
  expect(first).toMatchObject({ status: "fulfilled", value: { status: 201, contentType: "application/json", body: '{"id":"12345678901234567890","ok":true}' } });
  expect(second.status).toBe("rejected");
  expect(send).toHaveBeenCalledOnce();
  const { url, init, headers } = sent();
  expect(url).toBe("https://api.example.test/v1/issues?draft=1");
  expect(init).toMatchObject({ method: "POST", redirect: "manual", body: '{"title":"Hello"}' });
  expect(headers.get("authorization")).toBe("Bearer " + secret);
  expect(headers.get("x-version")).toBe("2026-01-01");
});

it.each([
  [{ auth: "header", name: "X-Api-Key" }, (s: ReturnType<typeof sent>) => s.headers.get("x-api-key"), secret],
  [{ auth: "header", name: "Authorization", prefix: "Token" }, (s: ReturnType<typeof sent>) => s.headers.get("authorization"), "Token " + secret],
  [{ auth: "query", name: "api_key" }, (s: ReturnType<typeof sent>) => new URL(s.url).searchParams.get("api_key"), secret],
  [{ auth: "basic", name: "demo" }, (s: ReturnType<typeof sent>) => s.headers.get("authorization"), "Basic " + Buffer.from("demo:" + secret).toString("base64")],
  [{ auth: "basic" }, (s: ReturnType<typeof sent>) => s.headers.get("authorization"), "Basic " + Buffer.from(secret + ":").toString("base64")],
])("sends the key as %j", async (auth, read, expected) => {
  const id = shared({ url: "https://api.example.test", ...auth });
  const access = await approved(id, { url: "https://api.example.test/a?b=c" });
  send.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await call("vault_run_action", access)).toEqual({ status: 204, body: "" });
  expect(read(sent())).toBe(expected);
  expect(new URL(sent().url).searchParams.get("b")).toBe("c");
});

it("never follows a redirect with the key", async () => {
  const access = await approved(shared(), { url: "https://api.example.test/v1/a" });
  send.mockResolvedValueOnce(new Response("", { status: 302, headers: { location: "https://evil.test/" } }));
  expect(await call("vault_run_action", access)).toMatchObject({ status: 302 });
  expect(send).toHaveBeenCalledOnce();
});

describe("responses", () => {
  const run = async (body: BodyInit, init: ResponseInit = {}, api: unknown = github) => {
    const access = await approved(shared(api), { url: "https://api.example.test/v1/a" });
    send.mockResolvedValueOnce(new Response(body, init));
    return call("vault_run_action", access);
  };
  it("returns service errors instead of hiding them", async () => {
    expect(await run('{"error":"not found"}', { status: 404 })).toMatchObject({ status: 404, body: '{"error":"not found"}' });
  });
  it("removes the key however the service encodes it", () => {
    const form = new URLSearchParams({ k: secret }).toString().slice(2);
    const unicode = [...secret].map(c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
    const html = secret.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    for (const text of [secret, encodeURIComponent(secret), encodeURIComponent(secret).replace(/%../g, hex => hex.toLowerCase()), form, unicode, html,
      JSON.stringify(secret).slice(1, -1), JSON.stringify(secret).slice(1, -1).replaceAll("/", "\\/"),
      Buffer.from(secret).toString("hex"), Buffer.from(secret).toString("base64"), Buffer.from(secret).toString("base64url"),
      Buffer.from("demo:" + secret).toString("base64"), Buffer.from("ab" + secret + "tail").toString("base64")]) {
      const output = redact("before " + text + " after", secret);
      expect(output).toContain("[redacted]");
      expect(output.startsWith("before ") && output.endsWith(" after")).toBe(true);
      // At most the characters sharing a base64 group with their neighbours remain.
      expect(output.length).toBeLessThan(40);
    }
    expect(redact("nothing here", secret)).toBe("nothing here");
  });
  it("does not return an echoed key", async () => {
    const result = await run(JSON.stringify({ next: "https://api.example.test/v1?api_key=" + encodeURIComponent(secret), auth: secret }),
      { headers: { "content-type": "application/json" } });
    expect(result.redacted).toBe(true);
    expect(JSON.stringify(result)).not.toContain(encodeURIComponent(secret));
    expect(JSON.parse(result.body as string)).toEqual({ next: "https://api.example.test/v1?api_key=[redacted]", auth: "[redacted]" });
  });
  it("bounds large replies and omits binary data", async () => {
    const large = await run("a".repeat(2 * 1024 * 1024));
    expect(large.truncated).toBe(true);
    expect((large.body as string).length).toBe(65536);
    send.mockReset();
    store.delete(store.list()[0]!.id);
    expect(await run(new Uint8Array([0xff, 0xd8, 0, 1]), { headers: { "content-type": "image/jpeg" } }))
      .toEqual({ status: 200, contentType: "image/jpeg", omitted: "binary" });
  });
  it("hides transport errors", async () => {
    const access = await approved(shared(), { url: "https://api.example.test/v1/a" });
    send.mockRejectedValueOnce(new Error(secret));
    const failure = await call("vault_run_action", access).catch(String);
    expect(failure).toMatch(/could not complete/);
    expect(failure).not.toContain(secret);
  });
});

it("explains what is missing without opening a request", async () => {
  const id = shared(null);
  await expect(call("vault_request_api", { itemId: id, url: "https://api.example.test/v1/a" })).rejects.toThrow(/Edit details/);
  editVault(store, undefined, "details", { id, revision: store.list()[0]!.updatedAt, details, api: github });
  await expect(call("vault_request_api", { itemId: id, url: "https://evil.test/v1/a" })).rejects.toThrow("https://api.example.test/v1");
  // Other error types reach the host as "Local operation failed".
  await expect(call("vault_request_api", { itemId: id, url: "https://evil.test/v1/a" })).rejects.toBeInstanceOf(McpError);
  await expect(call("vault_request_api", { itemId: id, url: "https://api.example.test/v1/a" })).resolves.toMatchObject({ state: "pending" });
  expect(lookup).toHaveBeenCalledOnce(); // Only the local check that the address holds no key.
});

it("a changed address cancels approvals and only the local editor can change it", async () => {
  const id = shared();
  const access = await approved(id, { url: "https://api.example.test/v1/a" });
  const update = (api?: unknown) => store.updateDetails(id, details, store.list()[0]!.updatedAt, api);
  update({ url: "https://other.example.test", auth: "bearer" });
  await expect(call("vault_run_action", access)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  update(); // Tags alone keep the address.
  expect(store.list()[0]!.api?.url).toBe("https://other.example.test");
  store.rotate(id, "another-value", details);
  expect(store.list()[0]!.api?.url).toBe("https://other.example.test");
  update(null);
  expect(store.list()[0]!.api).toBeUndefined();
  expect(() => update({ url: "https://api.example.test/another-value", auth: "bearer" })).toThrow("invalid-value");
  expect(agent.tools().some(tool => /details|address/.test(tool.name))).toBe(false);
});

it("a one-time share allows one request and names only the approved address", async () => {
  store.create("Service", "generic", secret, details, github);
  const share = await call("vault_request_share", { alias: "Service" }) as { requestId: string };
  const pending = agent.pending()[0]!;
  agent.share({ requestId: share.requestId, id: pending.itemId, revision: pending.updatedAt, duration: "once" });
  const { itemId, api } = await call("vault_request_status", share);
  expect(api).toBe("https://api.example.test/v1");
  // A malformed request does not spend the one-time handle.
  await expect(call("vault_request_api", { itemId, url: "https://evil.test/" })).rejects.toThrow();
  const access = await approved(itemId as string, { url: "https://api.example.test/v1/a" });
  await expect(call("vault_request_api", { itemId, url: "https://api.example.test/v1/a" })).rejects.toThrow();
  send.mockResolvedValueOnce(new Response("ok"));
  expect(await call("vault_run_action", access)).toMatchObject({ status: 200, body: "ok" });
});

it("stops an active request when access is revoked", async () => {
  const id = shared();
  const access = await approved(id, { url: "https://api.example.test/v1/a" });
  send.mockImplementationOnce((_url, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const running = call("vault_run_action", access);
  store.revoke(id, agent.caller);
  await expect(running).rejects.toThrow("could not complete");
  expect(store.activity()[0]).toMatchObject({ action: "failed", detail: "GET api.example.test/v1/a · stopped" });
});

it("lets an agent suggest an address for local review", async () => {
  const save = (api: unknown, extra: Args = {}) => call("vault_request_save", { alias: "New", provider: "generic", prefill: { kind: "api-key", api, ...extra } });
  await save(github);
  expect(agent.pending()[0]!.prefill).toEqual({ kind: "api-key", api: github });
  await expect(save({ url: "http://api.example.test", auth: "bearer" })).rejects.toThrow("invalid-api");
  await expect(save(github, { kind: "account" })).rejects.toThrow();
});

it("refuses an address on logins, authenticators and built-in services", () => {
  expect(() => store.create("Search", "brave-search", secret, details, github)).toThrow("invalid-api");
  expect(() => store.create("Site", "generic", { connection: { url: "https://example.test", username: "a" }, password: "pass-word" },
    { ...details, kind: "account" }, github)).toThrow("invalid-api");
});

describe("activity", () => {
  const log = () => store.activity().map(({ action, detail }) => [action, detail]);
  it("records what each request did without values, bodies or replies", async () => {
    const id = shared();
    const token = "T0kenLikeSegment1234567890";
    const access = await approved(id, { method: "POST", url: `https://api.example.test/v1/hooks/${token}?email=private%40example.test`,
      headers: { "X-Note": "private-header" }, body: '{"text":"private-body"}' });
    send.mockResolvedValueOnce(new Response("private-reply", { status: 201 }));
    await call("vault_run_action", access);
    expect(log().slice(0, 2)).toEqual([
      ["success", "POST api.example.test/v1/hooks/…?… · HTTP 201"],
      ["approved", "POST api.example.test/v1/hooks/…?…"],
    ]);
    expect(log().at(-1)).toEqual(["created", "API key · api.example.test"]);
    const stored = readFileSync(join(root, "vault", "index.json"), "utf8");
    for (const text of [secret, token, "private"]) expect(stored).not.toContain(text);
  });
  it("records denied, failed and expired work and address changes", async () => {
    const id = shared();
    const denied = await call("vault_request_api", { itemId: id, url: "https://api.example.test/v1/a" });
    agent.decide(denied.requestId, false);
    expect(log()[0]).toEqual(["denied", "GET api.example.test/v1/a"]);
    const access = await approved(id, { url: "https://api.example.test/v1/a" });
    send.mockRejectedValueOnce(new Error(secret));
    await call("vault_run_action", access).catch(() => {});
    expect(log()[0]).toEqual(["failed", "GET api.example.test/v1/a · provider error"]);
    store.updateDetails(id, details, store.list()[0]!.updatedAt, { url: "https://other.example.test", auth: "bearer" });
    expect(log()[0]).toEqual(["updated", "API address · other.example.test"]);
  });
  it("describes searches without their query", async () => {
    const item = store.create("Search", "brave-search", secret);
    store.grant(item.id, agent.caller);
    const { requestId } = await call("vault_request_access", { itemId: item.id, query: "private words" });
    agent.decide(requestId, true);
    send.mockResolvedValueOnce(Response.json({ web: { results: [{ title: "a", url: "https://example.test" }] } }));
    await call("vault_run_action", { requestId });
    expect(log()[0]).toEqual(["success", "Web search · api.search.brave.com · 1 result"]);
  });
  it("reads an index written before details were recorded and rejects unsafe ones", () => {
    shared();
    const path = join(root, "vault", "index.json");
    const state = JSON.parse(readFileSync(path, "utf8"));
    delete state.events[0].detail;
    writeFileSync(path, JSON.stringify(state));
    expect(log()[0]).toEqual(["granted", undefined]);
    for (const detail of ["a\nb", "x".repeat(241), 7]) {
      writeFileSync(path, JSON.stringify({ ...state, events: [{ ...state.events[0], detail }] }));
      expect(() => store.activity()).toThrow("invalid-storage");
    }
    state.items[0].api = { url: "http://evil.test", auth: "bearer" };
    writeFileSync(path, JSON.stringify(state));
    expect(() => store.list()).toThrow("invalid-storage");
    rmSync(path);
  });
});
