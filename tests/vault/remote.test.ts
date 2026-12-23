import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { afterEach, beforeEach, expect, it } from "vitest";
import { VaultRequests } from "../../src/vault/requests.js";
import { VaultStore } from "../../src/vault/store.js";
import { cert, key } from "./fixtures/self-signed.js";

let root: string, store: VaultStore, agent: VaultRequests, server: Server | undefined, received: Buffer[];
const password = "synthetic-password";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-vault-remote-"));
  received = [];
  const values = new Map<string, string>();
  store = new VaultStore(root, { platform: "linux", exec: (_bin, args, opts) => {
    const slot = args.at(-1)!;
    if (args[0] === "store") values.set(slot, opts.input!);
    return { status: 0, stdout: args[0] === "lookup" ? values.get(slot)! : "", stderr: "" };
  } });
  agent = new VaultRequests(store, async () => {});
});
afterEach(async () => {
  agent.close();
  if (server) await new Promise(resolve => server!.close(resolve));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const secure = (socket: Socket) => { new TLSSocket(socket, { isServer: true, key, cert }).on("error", () => {}); };
/** Only the first bytes of each protocol, enough to reach the TLS decision. */
const postgres = (tls: boolean) => (socket: Socket) => socket.once("data", chunk => {
  received.push(chunk);
  socket.write(tls ? "S" : "N");
  if (tls) secure(socket);
  else socket.on("data", more => received.push(more));
});
const mysql = (tls: boolean) => (socket: Socket) => {
  const body = Buffer.concat([Buffer.from("\x0a8.0.0\0\x01\0\0\0AAAAAAAA\0", "latin1"),
    Buffer.from([0x01, tls ? 0xaa : 0xa2, 33, 2, 0, 0x0f, 0, 21]), Buffer.alloc(10), Buffer.from("BBBBBBBBBBBB\0mysql_native_password\0")]);
  socket.write(Buffer.concat([Buffer.from([body.length, 0, 0, 0]), body]));
  if (tls) socket.once("readable", () => { socket.read(36); secure(socket); });
  else socket.on("data", chunk => received.push(chunk));
};

async function check(engine: string, answer?: (socket: Socket) => unknown) {
  let port = 1; // Nothing listens here.
  if (answer) {
    server = createServer(socket => { socket.on("error", () => {}); answer(socket); });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  }
  const item = store.create("Database", "generic", { password,
    connection: { engine, database: "private-reports", host: "127.0.0.1", port, username: "private-reader" } },
  { kind: "database", tags: [], scopes: [] });
  store.grant(item.id, agent.caller);
  const call = (name: string, args: Record<string, unknown>) => agent.tools().find(tool => tool.name === name)!.run(args) as Promise<any>;
  const { requestId } = await call("vault_request_access", { itemId: item.id, action: "db-check" });
  agent.decide(requestId, true, { localPlaintext: false });
  const error = await call("vault_run_action", { requestId }).then(() => "", e => e.message as string);
  await expect(call("vault_run_action", { requestId })).rejects.toThrow(); // One approval, one attempt.
  const { detail } = store.activity()[0]!;
  expect(detail).not.toContain("127.0.0.1"); // The agent message names loopback in its fixed advice.
  for (const text of [password, "private-", "127.0.0.1:", String(port) + " ", "synthetic.test"]) {
    expect(error + " " + detail + " ").not.toContain(text);
  }
  return { error, detail };
}

it.each([["postgresql", postgres], ["mysql", mysql], ["mariadb", mysql]])("%s: says when the server offers no TLS", async (engine, fake) => {
  const { error, detail } = await check(engine, fake(false));
  expect(error).toMatch(/does not offer TLS.*password was not sent.*local Vault window/i);
  expect(detail).toBe("Database · Check connection · server does not offer TLS");
  expect(Buffer.concat(received).toString("latin1")).not.toContain("private-");
});

it.each([["postgresql", postgres], ["mysql", mysql]])("%s: says when the certificate cannot be verified", async (engine, fake) => {
  const { error, detail } = await check(engine, fake(true));
  expect(error).toMatch(/certificate could not be verified/i);
  expect(detail).toBe("Database · Check connection · TLS certificate not verified");
});

it("keeps other failures general", async () => {
  const { error, detail } = await check("postgresql");
  expect(error).toContain("Action could not complete");
  expect(detail).toBe("Database · Check connection · remote failed");
});
