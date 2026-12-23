import { mkdtempSync, existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLocalHttp } from "../../src/local/http.js";
import { VaultRequests } from "../../src/vault/requests.js";
import { batchArguments, describeCommand, hideSecrets, parseRun, runCommand, showCommand } from "../../src/vault/run.js";
import { askSession, openSessions } from "../../src/vault/sessions.js";
import { VaultStore } from "../../src/vault/store.js";

const secret = "synthetic-run-key";
type Row = Record<string, any>;

describe("the command line", () => {
  const session = "session-0123456789abcdef";
  it("splits Vault's options from a command it does not read", () => {
    expect(parseRun(["--session", session, "--env", "A=x", "--env", "B=my key=1", "--", "psql", "--env", "C=z", "--", "-c"])).toEqual({
      session, env: [{ name: "A", alias: "x" }, { name: "B", alias: "my key=1" }], command: ["psql", "--env", "C=z", "--", "-c"] });
  });
  it.each([[[]], [["--", "psql"]], [["--env", "A=x"]], [["--env", "A=x", "--"]], [["--env", "A=x", "psql"]], [["--env", "A", "--", "psql"]],
    [["--env", "1A=x", "--", "psql"]], [["--env", "A=x", "--env", "A=y", "--", "psql"]], [["--session", "x", "--env", "A=x", "--", "psql"]],
    [["--key", secret, "--", "psql"]]])("refuses %j", argv => expect(parseRun(argv)).toBeUndefined());

  it("shows one readable line and logs no arguments", () => {
    expect(showCommand(["psql", "-c", "select 1;\n--\u202e x"])).toBe("psql -c 'select 1; --  x'");
    expect(showCommand(["echo", "x".repeat(3000)])).toHaveLength(2000);
    expect(describeCommand("/usr/bin/npm publish --tag x")).toBe("Command · npm publish");
    expect(describeCommand("curl https://private.test")).toBe("Command · curl");
  });
});

describe("hiding keys in output", () => {
  async function through(chunks: (string | Buffer)[], secrets = [secret]) {
    const stream = hideSecrets(secrets);
    const out: Buffer[] = [];
    stream.on("data", chunk => out.push(chunk));
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
    await new Promise(resolve => stream.once("end", resolve));
    return Buffer.concat(out).toString();
  }
  it("finds a key at every split point and leaves other text alone", async () => {
    const text = "a 한글 " + secret + " b" + secret + secret.slice(0, 5);
    const bytes = Buffer.from(text);
    for (let i = 0; i <= bytes.length; i++) {
      expect(await through([bytes.subarray(0, i), bytes.subarray(i)])).toBe("a 한글 [hidden by Agent Vault] b[hidden by Agent Vault]" + secret.slice(0, 5));
    }
    expect(await through([...text])).not.toContain(secret);
  });
  it("hides the longer of two overlapping keys and the lines of a private key", async () => {
    expect(await through(["abc123 abc"], ["abc", "abc123"])).toBe("[hidden by Agent Vault] [hidden by Agent Vault]");
    const pem = "-----BEGIN KEY-----\n" + "Q".repeat(64) + "\n-----END KEY-----";
    expect(await through(["x\r\n" + "Q".repeat(64) + "\r\n"], [pem])).toBe("x\r\n[hidden by Agent Vault]\r\n");
  });
});

it("quotes arguments for a Windows batch file so that none becomes a command", () => {
  const [, , , line] = batchArguments("C:\\npm\\npm.cmd", ["run", 'a"&calc', "%PATH%"]);
  expect(line).toMatch(/^"C:\\npm\\npm\.cmd /);
  // Every special character is escaped twice, so none is left bare.
  expect(line!.slice(1, -1).replace(/\^\^\^./g, "")).not.toMatch(/[&%"]/);
});

describe("asking the session", () => {
  let root: string, store: VaultStore, agent: VaultRequests;
  const launch = vi.fn(async () => {});
  const values = new Map<string, string>();
  const exec = (_bin: string, args: string[], opts: { input?: string }) => {
    const id = args.at(-1)!;
    if (args[0] === "store") values.set(id, opts.input!);
    return { status: 0, stdout: args[0] === "lookup" ? values.get(id)! : "", stderr: "" };
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-vault-run-"));
    values.clear(); launch.mockClear();
    store = new VaultStore(root, { platform: "linux", exec });
    agent = new VaultRequests(store, launch);
  });
  afterEach(() => { agent.close(); vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });
  const add = (alias = "shop-db", programs?: string[], value: unknown = secret, details?: unknown) =>
    store.create(alias, "generic", value, details, undefined, programs);
  const run = (program = "psql", aliases = ["shop-db"], path = "/usr/bin/" + program, by = agent, stop = new AbortController()) =>
    by.run({ aliases, program, path, command: program + " -c 1" }, stop.signal);
  const pending = async (by = agent) => {
    await vi.waitFor(() => expect(by.pending()).toHaveLength(1));
    return by.pending()[0] as Row;
  };
  const allow = (req: Row, scope?: "session", by = agent) => by.open({ requestId: req.id, revision: req.updatedAt, ...(scope ? { scope } : {}) });
  const ask = async (alias: string, program: string, by = agent) =>
    await by.tools().find(tool => tool.name === "vault_request_program")!.run({ alias, program }) as Row;

  it("asks once for each key, then runs any command without asking", async () => {
    const item = add();
    const first = run();
    const req = await pending();
    expect(req).toMatchObject({ kind: "run", itemId: item.id, available: true, run: { program: "psql", path: "/usr/bin/psql", command: "psql -c 1" } });
    expect(() => allow({ ...req, updatedAt: "x" })).toThrow("access-changed");
    expect(() => agent.open({ requestId: req.id, revision: req.updatedAt, scope: "always" })).toThrow("invalid-request");
    expect(() => agent.decide(req.id, true)).toThrow("invalid-request");
    allow(req);
    expect(await first).toEqual({ secrets: [secret] });
    expect(await run()).toEqual({ secrets: [secret] });
    expect(await run("node")).toEqual({ secrets: [secret] });
    expect(launch).toHaveBeenCalledOnce();
    // Another key and another session each ask for themselves.
    add("other", undefined, "second-key");
    const both = run("psql", ["shop-db", "OTHER"]);
    allow(await pending());
    expect(await both).toEqual({ secrets: [secret, "second-key"] });
    const second = new VaultRequests(store, launch);
    const theirs = run("psql", ["shop-db"], undefined, second);
    second.decide((await pending(second)).id, false);
    expect(await theirs).toEqual({ error: expect.stringContaining("denied") });
    second.close();
    expect(JSON.stringify(store.activity())).not.toMatch(/-c 1|synthetic|second-key/);
  });

  it("names what is missing instead of asking the user", async () => {
    add("shop-db", ["psql", "pg_dump"]);
    expect(await run("psql", ["nothing"])).toEqual({ error: expect.stringContaining("vault_request_save") });
    expect(await run("node")).toEqual({ error: "shop-db can only be used with psql, pg_dump.\nTo ask the user to add node, call vault_request_program." });
    expect(launch).not.toHaveBeenCalled();
    expect(store.activity()[0]).toMatchObject({ action: "failed", detail: "Command · node · only for psql, pg_dump" });
  });

  it("opens the program list for the user to edit, and then lets the program in", async () => {
    const item = add("shop-db", ["psql"]);
    expect(await ask("shop-db", "psql")).toMatchObject({ state: "allowed", onlyFor: ["psql"] });
    await expect(ask("shop-db", "node app.js")).rejects.toThrow("invalid-programs");
    await expect(ask("nothing", "node")).rejects.toThrow("vault_search");
    const { requestId } = await ask("shop-db", "node");
    const req = await pending();
    expect(req).toMatchObject({ kind: "program", program: "node", itemId: item.id });
    expect(() => agent.setPrograms({ requestId, revision: "x", programs: ["node"] })).toThrow("access-changed");
    agent.setPrograms({ requestId, revision: req.updatedAt, programs: ["psql", "node"] });
    expect(await run("node")).toEqual({ secrets: [secret] });
    expect(launch).toHaveBeenCalledOnce();
    // The user may also save without it.
    const next = await ask("shop-db", "curl");
    agent.setPrograms({ requestId: next.requestId, revision: store.list()[0]!.updatedAt, programs: ["psql"] });
    expect(await run("curl")).toEqual({ error: expect.stringContaining("only be used with psql") });
  });

  it("asks again when a restricted name leads to another file", async () => {
    add("shop-db", ["psql"]);
    const first = run();
    allow(await pending());
    await first;
    expect(await run()).toEqual({ secrets: [secret] });
    const fake = run("psql", ["shop-db"], "/tmp/project/psql");
    expect((await pending()).run.path).toBe("/tmp/project/psql");
    agent.decide(agent.pending()[0]!.id, false);
    expect(await fake).toEqual({ error: expect.stringContaining("denied") });
  });

  it("answers a repeated command with one window, and keeps it when the first gives up", async () => {
    add();
    const stop = new AbortController();
    const first = run("psql", ["shop-db"], undefined, agent, stop);
    const req = await pending();
    stop.abort();
    expect(await first).toEqual({ error: "Stopped." });
    const second = run();
    allow(req);
    expect(await second).toEqual({ secrets: [secret] });
    expect(launch).toHaveBeenCalledOnce();
  });

  it("gives a login's password, and stops at a change or a revoke", async () => {
    const connection = { engine: "postgresql", database: "shop", host: "db.test", port: 5432, username: "reader" };
    const item = add("shop-db", undefined, { connection, password: secret }, { kind: "database", tags: [], scopes: [] });
    const start = async () => { const reply = run(); allow(await pending()); return reply; };
    expect(await start()).toEqual({ secrets: [secret] });
    store.revoke(item.id, agent.caller);
    expect(agent.opened()).toEqual({});
    expect(await start()).toEqual({ secrets: [secret] });
    store.rotate(item.id, { connection, password: "new-password" }, undefined, store.list()[0]!.updatedAt);
    expect(await start()).toEqual({ secrets: ["new-password"] });
  });

  describe("with a device lock", () => {
    let guarded: VaultStore, session: VaultRequests;
    beforeEach(async () => {
      add(); add("npm", undefined, "npm-key");
      guarded = new VaultStore(root, { platform: "win32", exec, verify: async () => "verified" });
      // Only the lock is under test. Read keys through the simulated backend.
      Object.assign(guarded, { native: (store as unknown as Row).native });
      session = new VaultRequests(guarded, launch);
      await guarded.protection.unlock();
    });
    afterEach(() => { session.close(); guarded.protection.close(); });
    const use = async (alias: string, scope?: "session") => {
      const reply = run("psql", [alias], undefined, session);
      allow(await pending(session), scope, session);
      return reply;
    };

    it("keeps only the key allowed for the session through the automatic lock", async () => {
      await use("shop-db", "session");
      await use("npm");
      guarded.protection.invalidate(); // the same end as the deadline
      expect(guarded.protection.status().locked).toBe(true);
      expect(Object.values(session.opened())).toEqual(["session"]);
      expect(await run("psql", ["shop-db"], undefined, session)).toEqual({ secrets: [secret] });
      launch.mockClear();
      const closed = run("psql", ["npm"], undefined, session);
      await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
      expect(session.waiting()).toMatchObject({ count: 1 });
      await guarded.protection.unlock();
      allow(await pending(session), undefined, session);
      expect(await closed).toEqual({ secrets: ["npm-key"] });
    });

    it("Lock all closes every key, also from another process", async () => {
      await use("shop-db", "session");
      const other = new VaultStore(root, { platform: "win32", exec, verify: async () => "verified" });
      other.lockAll();
      expect(session.opened()).toEqual({});
      const reply = run("psql", ["shop-db"], undefined, session);
      await vi.waitFor(() => expect(session.waiting()).toMatchObject({ count: 1 }));
      guarded.lockAll();
      expect(await reply).toEqual({ error: expect.stringContaining("Vault locked") });
      expect(store.list().map(item => item.grants)).toEqual([[], []]);
    });

    it("does not reveal while locked whether an alias exists", async () => {
      guarded.lockAll();
      const stop = new AbortController();
      const reply = run("psql", ["nothing"], undefined, session, stop);
      await vi.waitFor(() => expect(session.waiting()).toMatchObject({ count: 1 }));
      expect(await ask("nothing", "node", session)).toMatchObject({ state: "pending", waitingFor: "unlock" });
      await guarded.protection.unlock();
      expect(await reply).toEqual({ error: expect.stringContaining("No credential named nothing") });
      expect(session.pending().filter(req => req.kind === "run")).toEqual([]);
    });

    it("ends the session's grants when the host closes it", async () => {
      await use("shop-db", "session");
      session.close();
      expect(store.list()[0]!.grants).toEqual([]);
    });
  });

  it("reaches the session over loopback with its private token only", async () => {
    const item = add();
    const app = await startLocalHttp({ mode: "vault-mcp", store, open: launch });
    try {
      const vault = join(root, "vault");
      const [found] = openSessions(vault);
      expect(found!.caller).toBe(app.requests!.caller);
      const path = join(vault, "sessions", found!.caller + ".json");
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      const { origin } = new URL(app.url);
      const body = { aliases: ["shop-db"], program: "psql", path: "/usr/bin/psql", command: "psql" };
      const post = (headers: Record<string, string>, data: unknown = body) => fetch(origin + "/run", { method: "POST",
        headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(data) });
      const auth = { Authorization: "Bearer " + found!.token };
      expect((await post({})).status).toBe(403);
      expect((await post({ Authorization: "Bearer " + "0".repeat(64) })).status).toBe(403);
      expect((await post({ ...auth, Origin: origin })).status).toBe(403);
      expect((await post(auth, { ...body, aliases: [] })).status).toBe(400);
      const reply = askSession(found!, body);
      const req = await pending(app.requests!);
      allow(req, undefined, app.requests!);
      expect(await reply).toEqual({ secrets: [secret] });
      expect(req.itemId).toBe(item.id);
      // A host that was killed leaves a file behind. The next run removes it.
      const dead = join(vault, "sessions", "session-" + "0".repeat(16) + ".json");
      writeFileSync(dead, JSON.stringify({ pid: 2 ** 30, port: 1, token: "0".repeat(64) }));
      expect(openSessions(vault)).toHaveLength(1);
      expect(existsSync(dead)).toBe(false);
    } finally { app.close(); }
    expect(readdirSync(join(root, "vault", "sessions"))).toEqual([]);
  });

  it("explains a run that cannot start", async () => {
    const vault = join(root, "vault");
    const fail = vi.fn((_message: string, code = 2) => code);
    const node = process.execPath;
    expect(await runCommand(["psql"], fail, vault)).toBe(2);
    expect(await runCommand(["--env", "A=x", "--", "no-such-program-here"], fail, vault)).toBe(127);
    expect(await runCommand(["--env", "A=x", "--", node], fail, vault)).toBe(1);
    expect(fail).toHaveBeenLastCalledWith(expect.stringContaining("No agent session"), 1);
    expect(await runCommand(["--session", "session-0123456789abcdef", "--env", "A=x", "--", node], fail, vault)).toBe(1);
    expect(fail).toHaveBeenLastCalledWith(expect.stringContaining("has ended"), 1);
    const apps = [await startLocalHttp({ mode: "vault-mcp", store, open: launch }), await startLocalHttp({ mode: "vault-mcp", store, open: launch })];
    try {
      expect(await runCommand(["--env", "A=x", "--", node], fail, vault)).toBe(1);
      expect(fail).toHaveBeenLastCalledWith(expect.stringContaining("Several"), 1);
    } finally { for (const app of apps) app.close(); }
  });
});
