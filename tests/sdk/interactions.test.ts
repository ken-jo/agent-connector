import { expect, it, vi } from "vitest";
import { createInteractions, mcpInteractions } from "../../src/sdk/index.js";

it("shows a negative option first, and only accepts an exact listed choice", async () => {
  const choose = vi.fn(async (_message: string, labels: string[]) => labels[0]);
  const ui = createInteractions({ choose });
  expect(await ui.approve("Publish?")).toEqual({ status: "declined" });
  expect(choose.mock.calls[0]?.[1]).toEqual(["Deny", "Approve once"]);
  expect(await ui.confirm("Include details?")).toEqual({ status: "declined" });
  expect(await ui.select("Pick one", ["Red", "Blue"])).toEqual({ status: "accepted", value: "Red" });
  choose.mockResolvedValueOnce("other");
  expect(await ui.select("Pick one", ["Red", "Blue"])).toEqual({ status: "failed" });
  choose.mockRejectedValueOnce(new Error("private"));
  expect(await ui.confirm("Continue?")).toEqual({ status: "failed" });
});

it("rejects malformed text, ambiguous choices, overlapping prompts and late approvals", async () => {
  const choose = vi.fn(() => new Promise<string>(() => {}));
  const ui = createInteractions({ choose });
  expect(await ui.confirm("\x1b[2J")).toEqual({ status: "failed" });
  expect(await ui.select("Pick", ["A", "Ａ"])).toEqual({ status: "failed" });
  expect(choose).not.toHaveBeenCalled();
  const cancel = new AbortController();
  const pending = ui.approve("Approve?", { signal: cancel.signal });
  expect(await ui.confirm("Second?")).toEqual({ status: "failed" });
  cancel.abort();
  expect(await pending).toEqual({ status: "cancelled" });
  expect(await ui.confirm("Timeout?", { timeoutMs: 5 })).toEqual({ status: "cancelled" });
  expect(await createInteractions().approve("Unavailable?")).toEqual({ status: "unavailable" });
});

it.each([
  [{ action: "accept", content: { choice: "Approve once" } }, "accepted"],
  [{ action: "accept", content: { choice: "Deny" } }, "declined"],
  [{ action: "decline" }, "declined"],
  [{ action: "cancel" }, "cancelled"],
  [{ action: "accept", content: {} }, "failed"],
  [{ action: "accept", content: { choice: true } }, "failed"],
  [{ action: "accept", content: { choice: "Approve once", other: true } }, "failed"],
  [{ action: "accept", content: { choice: "Yes" } }, "failed"],
] as const)("maps MCP result %j to %s", async (reply, expected) => {
  const elicit = vi.fn(async (_params: unknown) => reply);
  const decision = await mcpInteractions({ elicit }).approve("Approve?");
  expect(decision.status).toBe(expected);
  expect(elicit.mock.calls[0]?.[0]).toEqual({ message: "Approve?", requestedSchema: {
    type: "object", properties: { choice: { title: "Approval", type: "string", enum: ["Deny", "Approve once"] } },
    required: ["choice"],
  } });
});

it("covers only the featured hosts exactly once in the research tables and distinguishes installed UI from form negotiation", async () => {
  const { readFileSync } = await import("node:fs");
  const { featuredHostIds } = await import("../../site/src/featured-hosts.js");
  const { interactionSupport } = await import("../../src/sdk/index.js");
  const rows = [1, 2, 3].flatMap(i => {
    const text = readFileSync(new URL(`../../docs/research/interaction-0${i}.md`, import.meta.url), "utf8");
    return Array.from(text.matchAll(/^\| `([a-z0-9-]+)` \|/gm), match => match[1]);
  });
  expect(rows.sort()).toEqual([...featuredHostIds].sort());
  const report = readFileSync(new URL("../../docs/FEATURED-INTERACTIONS.ko.md", import.meta.url), "utf8");
  const tested = Array.from(report.matchAll(/^\| `([a-z0-9-]+)` \|/gm), m => m[1]);
  expect(tested.sort()).toEqual([...featuredHostIds].sort());
  const routes = await Promise.all([...featuredHostIds].map(id => interactionSupport(id)));
  expect(routes.filter(r => r?.extensionDriver).map(r => r?.host).sort()).toEqual(
    ["omp", "opencode", "pi", "vscode-copilot"]);
  expect(routes.filter(r => r?.editorReceiver === "vscode").map(r => r?.host).sort()).toEqual(["cline", "kilo", "vscode-copilot"]);
  expect(routes.filter(r => r?.editorReceiver === "jetbrains").map(r => r?.host).sort()).toEqual(["android-studio", "jetbrains-copilot"]);
  expect(routes.every(route => route?.form === "unknown")).toBe(true);
  expect((await interactionSupport("codex", {}))?.form).toBe("unavailable");
  expect((await interactionSupport("codex", { elicit: async () => ({}) }))?.form).toBe("negotiated");
});
