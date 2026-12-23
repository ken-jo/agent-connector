import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secretIndexPath, type ExecFn } from "../../src/core/secrets.js";
import { VaultStore } from "../../src/vault/store.js";

const caller = "session-0123456789abcdef";
const other = "session-aaaaaaaaaaaaaaaa";
const value = "fixture-private-credential";
let dir: string;
let store: VaultStore;
let accounts: Map<string, string>;
let exec: ExecFn;
let failWrites: boolean;
let failDeletes: boolean;

// Test the production SDK, with only the native secret-tool process replaced.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ac-vault-"));
  accounts = new Map();
  failWrites = false;
  failDeletes = false;
  exec = vi.fn<ExecFn>((_bin, args, opts) => {
    const id = args.at(-1)!;
    const ok = { status: 0, stderr: "", stdout: "" };
    switch (args[0]) {
      case "--help": return ok;
      case "store": {
        if (failWrites) throw new Error("untrusted backend output: " + opts.input);
        accounts.set(id, opts.input!);
        return ok;
      }
      case "lookup":
        return accounts.has(id) ? { ...ok, stdout: accounts.get(id)! } : { ...ok, status: 1 };
      case "clear":
        if (failDeletes) throw new Error("Keyring unavailable");
        accounts.delete(id);
        return ok;
      default: throw new Error("unexpected call");
    }
  });
  store = new VaultStore(dir, { platform: "linux", exec });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

describe("Agent Vault store", () => {
  it("keeps values in the native backend even when the SDK default is plaintext", () => {
    vi.stubEnv("AGENT_CONNECTOR_SECRETS_BACKEND", "file");
    const local = new VaultStore(dir, { platform: "linux", exec });
    expect(local.status()).toEqual({ backend: "secret-service", available: true });
    const key = local.create("회사 검색", "brave-search", value);
    expect(key).not.toHaveProperty("slot");
    expect(key.grants).toEqual([]);
    expect(accounts.size).toBe(1);
    expect(store.list()).toEqual([key]);
    expect(store.withSecret(key.id, secret => secret === value)).toBe(true);
    expect(JSON.stringify([key, store.list(), store.activity()])).not.toContain(value);
    for (const path of [join(dir, "vault", "index.json"), secretIndexPath(join(dir, "vault"), "agent-vault")]) {
      expect(readFileSync(path, "utf8")).not.toContain(value);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(existsSync(join(dir, "vault", "secrets", "file-store.json"))).toBe(false);
  });

  it("finds aliases, services and programs without reading a key", () => {
    const key = store.create("Company Search", "brave-search", value);
    const db = store.create("Shop", "generic", value, { kind: "pat", tags: ["private-label"], scopes: [] }, undefined, ["psql"]);
    vi.mocked(exec).mockClear();
    expect(store.search("")).toEqual([key, db]);
    expect(store.search("COMPANY")).toEqual([key]);
    expect(store.search("brave")).toEqual([key]);
    expect(store.search("psql")).toEqual([db]);
    expect(store.search("private-label")).toEqual([]);
    expect(store.find(" shop ")).toEqual(db);
    expect(store.find("sho")).toBeUndefined();
    expect(exec).not.toHaveBeenCalled();
  });

  it("releases a key only for the current grant of that session", () => {
    const { id } = store.create("Company", "generic", value);
    expect(() => store.release(id, caller, "", "Command")).toThrow("access-changed");
    const first = store.grant(id, caller);
    expect(store.release(id, caller, first, "Command · psql")).toBe(value);
    expect(store.activity()[0]).toMatchObject({ action: "success", caller, id, detail: "Command · psql" });
    expect(() => store.release(id, other, first, "Command")).toThrow("access-changed");
    store.revoke(id, caller);
    const next = store.grant(id, caller);
    expect(next > first).toBe(true);
    vi.mocked(exec).mockClear();
    expect(() => store.release(id, caller, first, "Command")).toThrow("access-changed");
    expect(exec).not.toHaveBeenCalled();
    expect(store.granted(id, caller, next)).toBe(true);
    expect(store.release(id, caller, next, "Command")).toBe(value);
  });

  it.each<[string, (id: string, revision: string) => void]>([
    ["a new key", id => store.rotate(id, "fixture-rotated")],
    ["new details", (id, revision) => store.updateDetails(id, { kind: "pat", tags: [], scopes: [] }, revision)],
    ["another program list", (id, revision) => store.updatePrograms(id, revision, ["psql"])],
    ["session cleanup", () => store.endSession(caller)],
  ])("%s ends the grant", (_name, change) => {
    const { id, updatedAt } = store.create("Company", "generic", value);
    const grant = store.grant(id, caller);
    change(id, updatedAt);
    expect(store.granted(id, caller, grant)).toBe(false);
    expect(() => store.release(id, caller, grant, "Command")).toThrow("access-changed");
    expect(store.list()[0]!.grants).toEqual([]);
  });

  it("keeps the program list through a rotation and records each change", () => {
    const { id, updatedAt } = store.create("Shop", "generic", value, undefined, undefined, ["psql"]);
    expect(store.rotate(id, "fixture-rotated").programs).toEqual(["psql"]);
    expect(() => store.updatePrograms(id, updatedAt, ["psql", "node"])).toThrow("access-changed");
    store.updatePrograms(id, store.list()[0]!.updatedAt, ["psql", "node"]);
    expect(store.activity()[0]).toMatchObject({ action: "updated", detail: "Only for · psql, node" });
    for (const bad of [["psql --all"], ["/usr/bin/psql"], ["psql", "PSQL"], "psql", Array(13).fill("x")]) {
      expect(() => store.updatePrograms(id, store.list()[0]!.updatedAt, bad)).toThrow("invalid-programs");
    }
    expect(store.updatePrograms(id, store.list()[0]!.updatedAt, [])).not.toHaveProperty("programs");
    expect(store.activity()[0]!.detail).toBe("Only for · any program");
  });

  it("ends a session without the keys it may keep", () => {
    const [a, b] = ["A key", "B key"].map(alias => store.create(alias, "generic", value).id) as [string, string];
    store.grant(a, caller); store.grant(b, caller); store.grant(b, other);
    store.endSession(caller, [a]);
    expect(store.list().map(item => item.grants)).toEqual([[caller], [other]]);
  });

  it("rotates in place and removes both old and deleted credentials", () => {
    const key = store.create("Search", "generic", value);
    const next = store.rotate(key.id, "fixture-replacement");
    expect(next.id).toBe(key.id);
    expect([...accounts.values()]).toEqual(["fixture-replacement"]);
    store.delete(key.id);
    expect(store.list()).toEqual([]);
    expect(accounts.size).toBe(0);
    expect(() => store.withSecret(key.id, () => true)).toThrow("not-found");
  });

  it("retains the original account after a failed save and suppresses backend errors", () => {
    const key = store.create("Search", "generic", value);
    failWrites = true;
    expect(() => store.rotate(key.id, "never-output")).toThrow(/^store-failed$/);
    expect(store.list()).toEqual([key]);
    expect([...accounts.values()]).toEqual([value]);
    expect(() => store.create("Other", "generic", "never-output")).toThrow(/^store-failed$/);
    expect(JSON.stringify(store.activity())).not.toContain("never-output");
    expect(store.list()).toEqual([key]);
  });

  it("retries an interrupted rotation cleanup on the next key mutation", () => {
    const key = store.create("Search", "generic", value);
    failDeletes = true;
    store.rotate(key.id, "fixture-replacement");
    expect(accounts.size).toBe(2);
    expect(store.withSecret(key.id, secret => secret === "fixture-replacement")).toBe(true);
    failDeletes = false;
    const reopened = new VaultStore(dir, { platform: "linux", exec });
    reopened.delete(key.id);
    expect(accounts.size).toBe(0);
  });

  it("rejects duplicates, invalid providers and empty inputs without updating the keystore", () => {
    store.create("Search", "generic", value);
    vi.mocked(exec).mockClear();
    expect(() => store.create("  SeARCH ", "brave-search", value)).toThrow("duplicate-alias");
    expect(() => store.create("invalid", "unknown" as "generic", value)).toThrow("invalid-item");
    expect(() => store.create("invalid\nname", "generic", value)).toThrow("invalid-item");
    expect(() => store.create("invalid", "generic", "   ")).toThrow("invalid-value");
    expect(() => store.create(value, "generic", value)).toThrow("invalid-value");
    expect(exec).not.toHaveBeenCalled();
  });

  it("stores only structured events and clears them independently", () => {
    const key = store.create("Search", "generic", value);
    store.record("denied", "", caller);
    store.record("success", key.id, caller);
    expect(store.activity()[0]).toMatchObject({ action: "success", caller, id: key.id });
    expect(() => store.record(value, key.id, caller)).toThrow("invalid-event");
    expect(() => store.record("approved", key.id, "unverified")).toThrow("invalid-event");
    store.clearActivity();
    expect(store.activity()).toEqual([]);
    expect(store.list()).toEqual([key]);
  });

  it("fails closed on unsupported platforms and a modified backend index", () => {
    const unsupported = new VaultStore(dir, { platform: "freebsd", exec });
    expect(unsupported.status().available).toBe(false);
    expect(() => unsupported.create("Search", "generic", value)).toThrow("backend-unavailable");
    const key = store.create("SDK", "generic", value);
    const path = secretIndexPath(join(dir, "vault"), "agent-vault");
    writeFileSync(path, readFileSync(path, "utf8").replace("secret-service", "file"));
    expect(() => store.withSecret(key.id, () => true)).toThrow();
    expect(() => store.rotate(key.id, value)).toThrow("invalid-storage");
    expect([...accounts.values()]).toEqual([value]);
  });

  it("does not replace malformed metadata", () => {
    mkdirSync(join(dir, "vault"));
    const path = join(dir, "vault", "index.json");
    writeFileSync(path, "not-json-" + value);
    expect(() => store.create("Search", "generic", value)).toThrow(/^invalid-storage$/);
    expect(readFileSync(path, "utf8")).toBe("not-json-" + value);
    expect(accounts.size).toBe(0);
  });

  it("fails busy on concurrent writes and releases the lock even on errors", () => {
    const path = join(dir, "vault", "write.lock");
    mkdirSync(path, { recursive: true });
    const marker = process.pid + "-ab12";
    writeFileSync(join(path, marker), "");
    expect(() => store.create("Search", "generic", value)).toThrow("busy");
    expect(readdirSync(path)).toEqual([marker]);
    expect(accounts.size).toBe(0);
  });

  it.skipIf(process.platform === "win32")("rejects a symlinked Vault home", () => {
    const target = join(dir, "outside");
    mkdirSync(target);
    symlinkSync(target, join(dir, "vault"));
    expect(() => store.create("Search", "generic", value)).toThrow("invalid-storage");
    expect(readdirSync(target)).toEqual([]);
  });
});

it("validates local metadata and blocks expired keys before backend lookup", () => {
  const details = { kind: "pat", tags: ["work"], scopes: ["read:docs"], expiresOn: "2020-01-01" };
  const item = store.create("Work", "generic", value, details);
  expect(store.list()[0]?.details).toEqual(details);
  expect(() => store.grant(item.id, caller)).toThrow("not-available");
  expect(store.search("")).toEqual([]);
  vi.mocked(exec).mockClear();
  expect(() => store.withSecret(item.id, () => true)).toThrow("key-expired");
  expect(exec).not.toHaveBeenCalled();
  expect(() => store.updateDetails(item.id, details, "")).toThrow("access-changed");
  for (const invalid of [{ tags: [value] }, { kind: "unsafe" }, { expiresOn: "2026-02-30" },
      { scopes: ["bad\nlabel"] }, { extra: "field" }]) {
    expect(() => store.create("Another", "generic", value, { ...details, ...invalid })).toThrow();
  }
  store.updateDetails(item.id, { ...details, expiresOn: "2099-01-01" }, store.list()[0]!.updatedAt);
  expect(store.activity()[0]?.action).toBe("updated");
  expect(store.withSecret(item.id, v => v === value)).toBe(true);
});

describe("Vault device protection", () => {
  it.each(["darwin", "win32"] as const)("blocks every data operation on a new %s process", async platform => {
    const verify = vi.fn(async () => "verified" as const);
    const guarded = new VaultStore(dir, { platform, exec, verify });
    const item = store.create("private", "generic", value);
    vi.mocked(exec).mockClear();
    const use = vi.fn();
    const blocked = [
      () => guarded.list(), () => guarded.search(""), () => guarded.activity(),
      () => guarded.create("another", "generic", value), () => guarded.rotate(item.id, value),
      () => guarded.delete(item.id), () => guarded.grant(item.id, caller), () => guarded.revoke(item.id, caller),
      () => guarded.clearActivity(), () => guarded.withSecret(item.id, use),
      () => guarded.updateDetails(item.id, { kind: "pat", tags: [], scopes: [] }, item.updatedAt),
      () => guarded.updatePrograms(item.id, item.updatedAt, ["psql"]), () => guarded.lockAll(30),
    ];
    for (const run of blocked) expect(run).toThrow("vault-locked");
    expect(use).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(await guarded.protection.unlock()).toMatchObject({ locked: false, minutes: 5 });
    expect(guarded.list()[0]?.alias).toBe("private");
    expect(new VaultStore(dir, { platform, exec, verify }).protection.status().locked).toBe(true);
    guarded.protection.close();
  });

  it("rejects cancellation, unavailable devices and provider errors without persisting access", async () => {
    for (const verify of [
      async () => "cancelled" as const, async () => "unavailable" as const,
      async () => { throw Error(value); },
    ]) {
      const guarded = new VaultStore(dir, { platform: "win32", exec, verify });
      await expect(guarded.protection.unlock()).rejects.toThrow(/^verification-(unavailable|cancelled)$/);
      expect(guarded.protection.status().locked).toBe(true);
      expect(() => guarded.list()).toThrow("vault-locked");
    }
    expect(existsSync(join(dir, "vault", "index.json"))).toBe(false);
  });

  it("enforces a fixed deadline unaffected by polling or repeated unlock calls", async () => {
    vi.useFakeTimers();
    try {
      const verify = vi.fn(async () => "verified" as const);
      const guarded = new VaultStore(dir, { platform: "darwin", exec, verify });
      const first = await guarded.protection.unlock();
      const lifetime = guarded.protection.requireOpen();
      vi.advanceTimersByTime(299_999);
      guarded.list();
      expect(await guarded.protection.unlock()).toEqual(first);
      expect(verify).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(lifetime.aborted).toBe(true);
      expect(() => guarded.list()).toThrow("vault-locked");
      await guarded.protection.unlock();
      vi.setSystemTime(Date.now() - 60_000);
      expect(guarded.protection.status().locked).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("serializes prompts and prevents late verification from undoing a lock in another host", async () => {
    let finish!: (v: "verified") => void;
    const slow = new VaultStore(dir, { platform: "darwin", exec,
      verify: () => new Promise(resolve => { finish = resolve; }) });
    const other = new VaultStore(dir, { platform: "darwin", exec, verify: async () => "verified" });
    const pending = slow.protection.unlock();
    await expect(slow.protection.unlock()).rejects.toThrow("busy");
    await other.protection.unlock();
    expect(() => other.lockAll(0)).toThrow("invalid-input");
    other.lockAll(1);
    finish("verified");
    await expect(pending).rejects.toThrow("verification-cancelled");
    expect(slow.protection.status()).toMatchObject({ minutes: 1, locked: true });
    expect(other.protection.status().locked).toBe(true);
    const state = JSON.parse(readFileSync(join(dir, "vault", "index.json"), "utf8"));
    expect(Object.keys(state.protection).sort()).toEqual(["epoch", "minutes"]);
  });
});

const host = { host: "example.internal", port: 22, username: "test-user" };
const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\n" + "Z".repeat(3600) + "\n-----END OPENSSH PRIVATE KEY-----\n";
const annotations = (kind: string) => ({ kind, tags: ["work"], scopes: [] });
it.each([
  ["ssh-login", host],
  ["ssh-key", host],
  ["account", { url: "https://example.test/login", username: "test-user" }],
  ["database", { ...host, port: 5432, engine: "postgresql", database: "reports" }],
] as const)("stores %s profiles in the native store and exposes only connection fields to the editor", (kind, connection) => {
  const data = kind === "ssh-key" ? { connection, privateKey, passphrase: value } : { connection, password: value };
  const item = store.create("Demo", "generic", data, annotations(kind));
  expect(store.connection(item.id, item.updatedAt)).toEqual(connection);
  expect(() => store.withSecret(item.id, String)).toThrow("not-available");
  expect(() => store.updateDetails(item.id, annotations("api-key"), item.updatedAt)).toThrow("invalid-details");
  if (kind === "ssh-key") expect(accounts.size).toBeGreaterThan(1);
  expect(() => store.connection(item.id, "")).toThrow("access-changed");
  const grant = store.grant(item.id, caller);
  expect(store.release(item.id, caller, grant, "Command")).toBe(kind === "ssh-key" ? privateKey : value);
  const visible = JSON.stringify([store.activity(),store.search(""),store.list()]) +
    readFileSync(join(dir,"vault","index.json"),"utf8");
  for (const v of [connection.username, value, privateKey.slice(0, 35), "example.internal"]) expect(visible).not.toContain(v);
  expect(store.search(host.username)).toEqual([]);
  const revision = store.list()[0]!.updatedAt;
  const replacement = { ...connection, username: "new-user" };
  const updated = store.rotate(item.id, { ...data, connection: replacement }, annotations(kind), revision);
  expect(store.connection(item.id, updated.updatedAt)).toEqual(replacement);
  store.delete(item.id);
  expect(accounts.size).toBe(0);
});
it("does not repurpose a login as a provider key, accept arbitrary fields or replace a good key on failed writes", () => {
  const data = { connection: host, privateKey, passphrase: value };
  const details = annotations("ssh-key");
  expect(() => store.create("Demo","brave-search",data,details)).toThrow();
  expect(() => store.create("Demo","generic",{...data,privateKey:"wrong"},details)).toThrow();
  expect(() => store.create("Demo","generic",{...data,connection:{...host,password:value}},details)).toThrow();
  const item = store.create("Demo","generic",data,details);
  failWrites = true;
  expect(() => store.rotate(item.id,data,details,item.updatedAt)).toThrow();
  failWrites = false;
  expect(store.connection(item.id,item.updatedAt)).toEqual(host);
  store.delete(item.id);
  expect(accounts.size).toBe(0);
});
