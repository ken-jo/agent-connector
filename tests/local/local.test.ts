import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocalHttp, type LocalApp } from "@ken-jo/agent-vault/embed";
import { startManager } from "../../src/local/server.js";
import { listenForPrivateInput } from "../../src/sdk/index.js";
import { openSession } from "./launch.js";

const value = "ac-test-local-synthetic-only";
let root: string;
let app: LocalApp | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-local-ui-"));
  for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"]) vi.stubEnv(name, root);
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", join(root, "data"));
});
afterEach(() => {
  app?.close();
  app = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function client(url: string) {
  const { origin, token } = await openSession(url);
  return async (path: string, body?: unknown) => {
    const response = await fetch(origin + "/api/" + path, {
      method: body ? "POST" : "GET", headers: { "X-AC-Local": token!, Origin: origin, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    expect(text).not.toContain(value);
    return { status: response.status, data: JSON.parse(text) };
  };
}

it("applies a user-chosen project and exclusions without executing connector code", async () => {
  const project = join(root, "repo");
  mkdirSync(join(project, ".cursor"), { recursive: true });
  writeFileSync(join(project, ".cursor/mcp.json"), JSON.stringify({mcpServers:{example:{command:"node",env:{TEST:value}}}}));
  writeFileSync(join(project, "agent-connector.config.js"), 'throw Error("must not load")');
  app = await startManager({});
  const api = await client(app.url);
  const { hosts } = (await api("settings")).data;
  const featured = hosts.filter((host: {featured: boolean}) => host.featured);
  expect(featured).toHaveLength(29);
  expect(featured.map((host: {id: string}) => host.id)).toEqual(expect.arrayContaining(["cursor", "kiro", "kilo", "windsurf"]));
  expect(hosts.length).toBeGreaterThan(featured.length);
  expect((await api("settings",{project:"relative",exclude:[]})).status).toBe(400);
  expect((await api("settings",{project,exclude:[]})).status).toBe(200);
  expect((await api("inventory")).data.servers).toContainEqual(expect.objectContaining({name:"example",scope:"project"}));
  await api("settings",{project,exclude:["cursor"]});
  expect((await api("inventory")).data.servers).not.toContainEqual(expect.objectContaining({host:"cursor"}));
  expect((await api("usage?days=0")).status).toBe(400);
  expect((await api("usage?days=7&host=cursor")).data.sources).toEqual([]);
});

it("accepts a single reviewed registration edit from the manager only", async () => {
  const path = join(root, ".codex", "config.toml");
  mkdirSync(join(root, ".codex"));
  const contents = '[mcp_servers.demo]\ncommand = "node"\n# preserve\n[mcp_servers.demo.env]\nEXAMPLE = "' + value + '"\n';
  writeFileSync(path, contents);
  app = await startManager({});
  const api = await client(app.url);
  const edit = async () => (await api("inventory")).data.servers.find((s: {host:string}) => s.host === "codex").edit;
  const first = await edit();
  expect(first.enabled).toBe(true);
  writeFileSync(path, contents + "# changed\n");
  expect((await api("server-toggle", first)).status).toBe(400);
  const second = await edit();
  expect((await api("server-toggle", second)).status).toBe(200);
  expect((await api("server-toggle", second)).status).toBe(400);
  expect((await edit()).enabled).toBe(false);
  const stale = await edit();
  await api("settings", { project: "", exclude: ["codex"] });
  expect((await api("server-toggle", stale)).status).toBe(400);
  app.close();
  app = await startLocalHttp({ mode: "vault" });
  expect((await (await client(app.url))("server-toggle", stale)).status).toBe(404);
});


it("serves the Manager pages next to the packaged Vault pages behind one launch link", async () => {
  app = await startManager({});
  const { origin } = new URL(app.url);
  for (const path of ["/", "/vault"]) {
    const html = await (await fetch(origin + path)).text();
    const files = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:js|css))"/g)];
    expect(files).toHaveLength(4);
    for (const [, name] of files) expect((await fetch(origin + name)).status).toBe(200);
  }
  expect((await fetch(origin + "/api/vault")).status).toBe(403);
  expect((await fetch(origin + "/api/settings")).status).toBe(403);
  const api = await client(app.url);
  expect((await api("vault")).data.manager).toBe(true);
  expect((await openSession(app.url)).error).toBe("launch-reused");
});

// Vault ships its own build of the channel. Extensions listen with this SDK.
it("receives a private input request from the packaged Vault through the SDK channel", async () => {
  const open = vi.fn(async () => {});
  app = await startLocalHttp({ mode: "vault-mcp", open });
  const requests: unknown[] = [];
  const receiver = await listenForPrivateInput("agent-vault", async request => { requests.push(request); return "cancelled"; });
  try {
    const save = app.requests!.tools().find(tool => tool.name === "vault_request_save")!;
    expect(await save.run({ alias: "work", provider: "generic" })).toMatchObject({ channel: "terminal", state: "denied" });
    expect(requests).toEqual([{ alias: "work", provider: "generic" }]);
    expect(open).not.toHaveBeenCalled();
  } finally { receiver.close(); }
});
