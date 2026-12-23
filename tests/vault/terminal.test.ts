import { expect, it, vi } from "vitest";
import { addFromTerminal } from "../../src/vault/terminal.js";

const store = () => ({
  status: () => ({ available: true, backend: "mock" }),
  create: vi.fn(),
});

it("sends input only to the store and reports a fixed outcome", async () => {
  const mock = store();
  const prompt = vi.fn(async () => "example-input");
  expect(await addFromTerminal("work", "generic", prompt, mock)).toBe("Saved locally. Agents can find the alias, not the key.");
  expect(mock.create).toHaveBeenCalledWith("work", "generic", "example-input");
  mock.create.mockImplementation(() => { throw Error("example-input"); });
  expect(await addFromTerminal("work", "generic", prompt, mock)).not.toContain("example-input");
});

it("does not prompt for an invalid label, unknown service or unavailable store", async () => {
  const mock = store();
  const prompt = vi.fn();
  await addFromTerminal("unsafe\nlabel", "generic", prompt, mock);
  await addFromTerminal("work", "other", prompt, mock);
  await addFromTerminal("work", "generic", prompt, { ...mock, status: () => ({ available: false, backend: "mock" }) });
  expect(prompt).not.toHaveBeenCalled();
});

it("cancels without saving or sharing", async () => {
  const mock = store();
  expect(await addFromTerminal("work", "brave-search", async () => undefined, mock)).toBe("Cancelled.");
  expect(mock.create).not.toHaveBeenCalled();
});
