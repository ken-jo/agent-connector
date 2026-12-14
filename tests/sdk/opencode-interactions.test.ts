import { describe, expect, it, vi } from "vitest";
import plugin, { openCodeInteractions } from "../../connectors/opencode-interactions.js";

// OpenCode supplies the virtual module at runtime. Exercise the actual SDK from source.
vi.mock("@opencode/plugin/tui", () => ({ Plugin: { define: (value: unknown) => value } }));
vi.mock("../../dist/sdk/index.js", () => import("../../src/sdk/interactions.js"));

function session() {
  const dialog = { confirm: vi.fn(), select: vi.fn(), clear: vi.fn() };
  const show = vi.fn();
  const layer = vi.fn();
  const close = plugin.setup({ keymap: { layer }, ui: { dialog, toast: { show } } } as never);
  const command = layer.mock.calls[0]![0]().commands[0];
  return { dialog, show, command, close };
}

describe("OpenCode v2 native dialogs", () => {
  it("exposes the command in the palette and slash menu and walks all three steps", async () => {
    const { command, dialog, show } = session();
    expect(command).toMatchObject({ palette: true, slash: { name: "ac-interact", arguments: true } });
    dialog.select.mockResolvedValueOnce("Approve once").mockResolvedValueOnce("Detailed");
    dialog.confirm.mockResolvedValue(true);
    await command.run();
    expect(dialog.select.mock.calls[0]![0]).toMatchObject({
      current: "Deny", options: [{ value: "Deny" }, { value: "Approve once" }],
    });
    expect(dialog.confirm).toHaveBeenCalledWith(expect.objectContaining({ label: { cancel: "No", confirm: "Yes" } }));
    expect(show).toHaveBeenCalledWith({ variant: "success", message: "Preview complete · Detailed" });
  });

  it("stops after a denial or dismissal and never renders arbitrary command text", async () => {
    const { command, dialog, show } = session();
    dialog.select.mockResolvedValueOnce("Deny");
    await command.run();
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ message: "Preview declined." }));
    await command.run("confirm");
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ message: "Preview cancelled." }));
    await command.run("untrusted-input");
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ variant: "warning" }));
    expect(JSON.stringify(show.mock.calls)).not.toContain("untrusted-input");
    expect(dialog.select).toHaveBeenCalledTimes(1);
    expect(dialog.confirm).toHaveBeenCalledTimes(1);
  });

  it("guards against duplicate prompts and closes a pending dialog on unload", async () => {
    const { command, dialog, show, close } = session();
    dialog.select.mockImplementation(() => new Promise(resolve => dialog.clear.mockImplementation(() => resolve(undefined))));
    const pending = command.run("select");
    await command.run("approve");
    expect(dialog.select).toHaveBeenCalledTimes(1);
    expect(typeof close).toBe("function");
    if (typeof close === "function") close();
    await pending;
    expect(dialog.clear).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
  });

  it("rejects unknown values and treats explicit false as a decline", async () => {
    const { dialog } = session();
    const ui = openCodeInteractions(dialog as never);
    dialog.select.mockResolvedValue("unknown");
    dialog.confirm.mockResolvedValue(false);
    expect(await ui.select("Choose", ["First", "Second"])).toEqual({ status: "failed" });
    expect(await ui.confirm("Continue?")).toEqual({ status: "declined" });
  });
});
