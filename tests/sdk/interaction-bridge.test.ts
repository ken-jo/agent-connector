import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listenForInteractions, requestInteraction } from "../../src/sdk/interaction-bridge.js";

let root: string;
let receiver: Awaited<ReturnType<typeof listenForInteractions>> | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-public-dialog-"));
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", root);
});
afterEach(() => {
  receiver?.close();
  receiver = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("routes three public question types to an opt-in receiver and cleans up", async () => {
  const select = () => requestInteraction("manager", "select", "View?", ["A", "B"]);
  expect(await select()).toEqual({ status: "unavailable" });
  receiver = await listenForInteractions("manager", {
    async choose(_, labels, _signal, kind) {
      return kind === "approve" ? labels[0] : kind === "select" ? labels[1] : undefined;
    },
  });
  expect(await select()).toEqual({ status: "accepted", value: "B" });
  expect(await requestInteraction("manager", "approve", "Use compact format?", [])).toEqual({ status: "declined" });
  expect(await requestInteraction("manager", "confirm", "Use the sample?", ["No", "Yes"])).toEqual({ status: "cancelled" });
  expect(await requestInteraction("other", "confirm", "Continue?", [])).toEqual({ status: "unavailable" });
  await expect(listenForInteractions("manager", { choose: async () => undefined })).rejects.toThrow();
  receiver.close();
  receiver = undefined;
  expect(await select()).toEqual({ status: "unavailable" });
});

it("invalid alternatives and driver results cannot become accepted decisions", async () => {
  const choose = vi.fn(async () => "not a choice");
  receiver = await listenForInteractions("manager", { choose });
  expect(await requestInteraction("manager", "approve", "Question", ["Approve", "Deny"])).toEqual({ status: "failed" });
  expect(await requestInteraction("manager", "select", "Question", ["A", "A"])).toEqual({ status: "failed" });
  expect(await requestInteraction("manager", "select", "Question", ["A", "$(icon)"])).toEqual({ status: "failed" });
  expect(choose).not.toHaveBeenCalled();
  expect(await requestInteraction("manager", "select", "Question", ["A", "B"])).toEqual({ status: "failed" });
  expect(choose).toHaveBeenCalledOnce();
});

it("refuses unauthenticated, browser-origin and extra-field traffic", async () => {
  const choose = vi.fn(async () => "Yes");
  receiver = await listenForInteractions("manager", { choose });
  const { port, token } = JSON.parse(readFileSync(join(root, "interactions/manager.json"), "utf8"));
  const send = (headers: Record<string, string>, extra = {}) =>
    fetch("http://127.0.0.1:" + port + "/preference", {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ kind: "confirm", message: "Question", labels: [], ...extra }),
    });
  const auth = { Authorization: "Bearer " + token };
  expect((await send({})).status).toBe(403);
  expect((await send({ ...auth, Origin: "https://example.org" })).status).toBe(403);
  expect(await (await send(auth, { secret: "unexpected" })).json()).toEqual({ status: "failed" });
  expect(choose).not.toHaveBeenCalled();
});

it("disallows concurrent UI and propagates caller cancellation to the driver", async () => {
  let start!: () => void, stop!: () => void;
  const started = new Promise<void>(r => { start = r; });
  const stopped = new Promise<void>(r => { stop = r; });
  receiver = await listenForInteractions("manager", {
    choose: (_question, _labels, signal) => new Promise(resolve => {
      start();
      signal.addEventListener("abort", () => { stop(); resolve(undefined); });
    }),
  });
  const controller = new AbortController();
  const first = requestInteraction("manager", "select", "View?", ["A", "B"], controller.signal);
  await started;
  expect(await requestInteraction("manager", "confirm", "Other view?", [])).toEqual({ status: "failed" });
  controller.abort();
  expect(await first).toEqual({ status: "cancelled" });
  await stopped;
});

it("validates the caller timeout and cancels slow public prompts", async () => {
  receiver = await listenForInteractions("manager", { choose: async () => new Promise(() => {}) });
  for (const timeoutMs of [-1, 0, 300001, 3.5]) {
    expect(await requestInteraction("manager", "confirm", "Continue?", [], undefined, { timeoutMs })).toEqual({ status: "failed" });
  }
  expect(await requestInteraction("manager", "confirm", "Continue?", [], undefined, { timeoutMs: 40 })).toEqual({ status: "cancelled" });
});

it("keeps declines in the host and forwards only when the host lacks forms", async () => {
  const { hostInteractions } = await import("../../src/sdk/host-interactions.js");
  const choose = vi.fn(async () => "Today");
  receiver = await listenForInteractions("agent-manager", { choose });
  const form = hostInteractions("agent-manager", { elicit: async () => ({ action: "decline" }) });
  expect(await form.approve("Continue?")).toEqual({ status: "declined" });
  expect(choose).not.toHaveBeenCalled();
  const { managerTools } = await import("../../src/manager/mcp.js");
  choose.mockResolvedValueOnce("Today").mockResolvedValueOnce("No").mockResolvedValueOnce("Deny");
  const result = await managerTools().find(t => t.name === "manager_usage")!.run(
    { interactive: true }, { signal: new AbortController().signal });
  expect(result).toEqual({ status: "declined" });
  expect(choose).toHaveBeenCalledTimes(3);
});
