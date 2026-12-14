import { expect, it, vi } from "vitest";
import register from "../../connectors/amp-interactions.js";
import { addFromTerminal } from "../../dist/vault/terminal.js";

vi.mock("../../dist/sdk/index.js", () => import("../../src/sdk/interactions.js"));
vi.mock("../../dist/vault/terminal.js", () => ({ addFromTerminal: vi.fn() }));

function harness() {
  const ui = {
    select: vi.fn(async () => "Detailed"),
    confirm: vi.fn(async () => true),
    input: vi.fn(),
    notify: vi.fn(),
  };
  const commands = new Map<string, (ctx: { ui: typeof ui }) => Promise<void>>();
  const tools = new Map<string, (args: unknown, ctx: { ui: typeof ui; signal?: AbortSignal }) => Promise<string>>();
  register({
    registerCommand: (name: string, _: unknown, fn: NonNullable<ReturnType<typeof commands.get>>) => commands.set(name, fn),
    registerTool: ({ name, execute }: { name: string; execute: NonNullable<ReturnType<typeof tools.get>> }) => tools.set(name, execute),
  } as unknown as Parameters<typeof register>[0]);
  return {
    ui,
    run: (command = "ac-interact") => commands.get(command)!({ ui }),
    ask: (choices = ["Brief", "Detailed"], signal?: AbortSignal) => tools.get("ac_choose")!({ question: "Format?", choices }, { ui, signal }),
  };
}

it("uses Amp human-only dialogs and stops on decline", async () => {
  const { ui, run } = harness();
  ui.confirm.mockResolvedValueOnce(false);
  await run();
  expect(ui.select).not.toHaveBeenCalled();
  await run();
  expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ requireHuman: true, confirmButtonText: "Approve once" }));
  expect(ui.select).toHaveBeenCalledWith(expect.objectContaining({ allowOther: false, skipIfUnwatched: true }));
  expect(ui.notify).toHaveBeenCalledWith("Preview complete · Detailed");
});

it("returns a bounded preference, rejects other values and prevents overlap", async () => {
  const { ui, ask } = harness();
  expect(JSON.parse(await ask(undefined, AbortSignal.abort()))).toEqual({ status: "cancelled" });
  expect(ui.select).not.toHaveBeenCalled();
  const first = ask();
  expect(JSON.parse(await ask())).toEqual({ status: "unavailable" });
  expect(JSON.parse(await first)).toEqual({ status: "accepted", value: "Detailed" });
  ui.select.mockResolvedValueOnce("unlisted");
  expect(JSON.parse(await ask())).toEqual({ status: "failed" });
  expect(JSON.parse(await ask(["one"]))).toEqual({ status: "failed" });
});

it("uses an owner-only secret dialog for the key and reports only a fixed outcome", async () => {
  const { ui, run } = harness();
  ui.input.mockResolvedValueOnce("demo").mockResolvedValueOnce("synthetic-value");
  vi.mocked(addFromTerminal).mockImplementationOnce(async (_, __, prompt) => {
    expect(await prompt("Private")).toBe("synthetic-value");
    return "Saved locally. Alias sharing is off.";
  });
  await run("vault-add");
  expect(ui.input).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Private", requireHuman: true, secret: true }));
  expect(ui.notify).toHaveBeenCalledWith("Saved locally. Alias sharing is off.");
});
