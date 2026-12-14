import { expect, it, vi, afterEach, beforeEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTER_REGISTRY } from "../../src/adapters/registry.js";
import { capturePrivateInput, ompPrompt, vscodePrompt, privateInputSupport,
  listenForPrivateInput, requestPrivateInput } from "../../src/sdk/index.js";

let root: string;
let receiver: Awaited<ReturnType<typeof listenForPrivateInput>> | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-input-"));
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", root);
});
afterEach(() => {
  receiver?.close();
  receiver = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
const request = { alias: "work", provider: "generic" };
const sample = "synthetic-test-input";
it("classifies the full registry by local stdio support without promising embedded UI", async () => {
  const hosts = await Promise.all(ADAPTER_REGISTRY.map(a => privateInputSupport(a.id)));
  expect(hosts.filter(h => h?.localMcp === "installable")).toHaveLength(45);
  expect(hosts.filter(h => h?.localMcp === "manual").map(h => h?.host)).toEqual(["jetbrains-copilot"]);
  expect(hosts.filter(h => !h?.companion).map(h => h?.host).sort()).toEqual(["android-studio", "pi"]);
  expect(await privateInputSupport("unknown")).toBeUndefined();
});
it("uses explicit password options and refuses headless OMP", async () => {
  const input = vi.fn(async () => sample);
  const save = vi.fn();
  expect(ompPrompt({ mode: "rpc", hasUI: true, ui: { input } })).toBeUndefined();
  const prompt = ompPrompt({ mode: "tui", hasUI: true, ui: { input } })!;
  expect(await capturePrivateInput({ label: "demo", prompt, save })).toBe("saved");
  expect(input).toHaveBeenCalledWith("demo", expect.any(String), expect.objectContaining({ secret: true }));
  const showInputBox = vi.fn(async () => undefined);
  expect(await capturePrivateInput({ label: "demo", prompt: vscodePrompt({ showInputBox }), save })).toBe("cancelled");
  expect(showInputBox).toHaveBeenCalledWith(expect.objectContaining({ password: true }));
  expect(save).toHaveBeenCalledTimes(1);
});
it("does not save on late completion or expose exceptions", async () => {
  const stop = new AbortController();
  const save = vi.fn();
  expect(await capturePrivateInput({ label: "demo", prompt: async () => { stop.abort(); return sample; },
    save, signal: stop.signal })).toBe("cancelled");
  expect(save).not.toHaveBeenCalled();
  expect(await capturePrivateInput({ label: "demo", prompt: async () => { throw Error(sample); }, save })).toBe("failed");
});
it("isolates connectors and limits both directions of the channel", async () => {
  const handle = vi.fn(async () => sample as "saved");
  receiver = await listenForPrivateInput("test-input", handle);
  await expect(listenForPrivateInput("test-input", handle)).rejects.toThrow();
  expect(await requestPrivateInput("another", request)).toBe("unavailable");
  expect(await requestPrivateInput("test-input", { ...request, alias: "a\n" })).toBe("failed");
  expect(handle).not.toHaveBeenCalled();
  const untrusted = { ...request, value: sample };
  expect(await requestPrivateInput("test-input", untrusted)).toBe("failed");
  expect(handle).toHaveBeenCalledWith(request, expect.any(AbortSignal));
  expect(readFileSync(join(root,"private-input/test-input.json"), "utf8")).not.toContain(sample);
});
it("rejects concurrent prompts and aborts the active prompt on disconnect", async () => {
  let enter!: () => void, leave!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; });
  const stopped = new Promise<void>(resolve => { leave = resolve; });
  receiver = await listenForPrivateInput("demo", (_, signal) => new Promise(resolve => {
    enter();
    signal.addEventListener("abort", () => { leave(); resolve("cancelled"); });
  }));
  const controller = new AbortController();
  const first = requestPrivateInput("demo", request, controller.signal);
  await started;
  expect(await requestPrivateInput("demo", request)).toBe("busy");
  controller.abort();
  expect(await first).toBe("cancelled");
  await stopped;
});
