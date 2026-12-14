import { expect, it, vi } from "vitest";

// Exercise the shipped extension entry points against the current source build.
vi.mock("../../dist/sdk/index.js", () => import("../../src/sdk/index.js"));
vi.mock("../../dist/vault/terminal.js", () => import("../../src/vault/terminal.js"));
import registerPi, { piPrompt } from "../../connectors/pi-interactions.mjs";
import registerOmp from "../../connectors/omp-vault.mjs";

function host(register = registerPi) {
  const commands = new Map();
  const tools = new Map();
  register({
    zod: register === registerOmp ? {
      object: (fields: unknown) => ({ strict: () => fields }),
      string: () => ({}), array: () => ({}), enum: () => ({ optional: () => ({}) }),
    } : undefined,
    registerCommand(name: string, command: unknown) { commands.set(name, command); },
    registerTool(tool: { name: string }) { tools.set(tool.name, tool); },
  });
  const select = vi.fn(async (_message: string, labels: string[]) => labels[0]);
  const notify = vi.fn();
  const ctx = { mode: "tui", hasUI: true, ui: { select, notify } };
  const command = (args = "") => commands.get("ac-interact").handler(args, ctx);
  const tool = (signal?: AbortSignal) => tools.get("ac_choose").execute(
    "id", { question: "Format?", choices: ["Short", "Long"] }, signal, undefined, ctx,
  );
  return { command, tool, ctx, select, notify, tools };
}

it("routes native preference questions to each extension's local selector", async () => {
  for (const register of [registerPi, registerOmp]) {
    const { tool, select, tools } = host(register);
    select.mockResolvedValueOnce("Long");
    expect(JSON.parse((await tool()).content[0].text)).toMatchObject({ status: "accepted", value: "Long" });
    expect(select).toHaveBeenCalledTimes(1);
    expect(tools.has("vault_save_local")).toBe(true);
  }
});

it("stops the preview when the native selector is dismissed and permits a retry", async () => {
  const { command, select, notify } = host();
  select.mockResolvedValueOnce(undefined);
  await command();
  expect(select).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("Preview cancelled.", "info");
  await command("select");
  expect(notify).toHaveBeenCalledWith("Preview complete · Brief", "info");
});

it("never calls interactive selectors in a non-interactive session", async () => {
  const { command, tool, select, ctx } = host();
  ctx.mode = "rpc";
  expect(JSON.parse((await tool()).content[0].text).status).toBe("unavailable");
  await command("approve");
  expect(select).not.toHaveBeenCalled();
});

it("does not interrupt an OMP dialog with a second preference or secret prompt", async () => {
  const { command, tool, select, tools, ctx } = host(registerOmp);
  let dismiss!: () => void;
  select.mockImplementationOnce(() => new Promise(resolve => { dismiss = () => resolve(undefined); }));
  const pending = command("confirm");
  expect(JSON.parse((await tool()).content[0].text).status).toBe("unavailable");
  const result = await tools.get("vault_save_local").execute("id", { alias: "sample" }, undefined, undefined, ctx);
  expect(result.content[0].text).toContain("active");
  expect(select).toHaveBeenCalledTimes(1);
  dismiss();
  await pending;
});

it("keeps Pi custom input out of the render and completion payload and declines on escape", async () => {
  const done = vi.fn();
  const sample = "Synthetic723";
  const custom = (factory: Function) => new Promise(resolve => {
    const component = factory({ requestRender: vi.fn() }, {}, { matches: () => false }, (ok: boolean) => {
      done(ok);
      resolve(ok);
    });
    component.handleInput("\x1b[200~" + sample + "\x1b[201~");
    const display = component.render(100).join("\n");
    expect(display).not.toContain(sample);
    expect(display).toContain("•".repeat(sample.length));
    component.handleInput("\x1b");
    component.handleInput("\r");
    component.dispose();
  });
  const prompt = piPrompt({ mode: "tui", hasUI: true, ui: { custom } });
  expect(await prompt!("Agent Vault")).toBeUndefined();
  expect(done.mock.calls).toEqual([[false]]);
  expect(piPrompt({ mode: "rpc", hasUI: true, ui: { custom } })).toBeUndefined();
});

it("ignores late input after a cancelled Pi tool request", async () => {
  const controller = new AbortController();
  const custom = (factory: Function) => new Promise(resolve => {
    const component = factory({ requestRender: vi.fn() }, {}, { matches: () => false }, resolve);
    component.handleInput("Synthetic");
    controller.abort();
    component.handleInput("\r");
    expect(component.render(80).join("")).not.toContain("•");
  });
  const prompt = piPrompt({ mode: "tui", hasUI: true, ui: { custom } });
  expect(await prompt!("Agent Vault", controller.signal)).toBeUndefined();
});
