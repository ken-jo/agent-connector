import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { describe, expect, it, vi } from "vitest";
import { serveStdio, type McpTool } from "../../src/manager/stdio.js";

const form = {
  message: "Continue?",
  requestedSchema: { type: "object", properties: { proceed: { type: "boolean" } }, required: ["proceed"] },
};
const tool: McpTool = {
  name: "choose", description: "Choose", inputSchema: { type: "object", additionalProperties: false },
  run: (_, ctx) => ctx?.elicit ? ctx.elicit(form) : { action: "unsupported" },
};
const accepted = { action: "accept", content: { proceed: true } };

async function session(capabilities: object, protocolVersion = "2025-11-25", timeout = 3000, handler = tool) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output });
  const replies = lines[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await replies.next()).value);
  const send = (frame: object) => input.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  const call = (id = 1) => send({ id, method: "tools/call", params: { name: "choose" } });
  const done = serveStdio("test", [handler], { input, output, elicitationTimeoutMs: timeout });
  const close = async () => { input.end(); await done; lines.close(); output.end(); };
  send({ method: "initialize", id: 0, params: { protocolVersion, capabilities } });
  expect((await next()).id).toBe(0);
  send({ method: "notifications/initialized" });
  return { next, send, call, close };
}

describe("MCP client form negotiation", () => {
  it.each([
    ["2025-06-18", {}, undefined],
    ["2025-11-25", {}, "form"],
    ["2025-11-25", { form: {}, url: {} }, "form"],
  ] as const)("accepts advertised %s %j and handles ping while waiting", async (version, elicitation, mode) => {
    const rpc = await session({ elicitation }, version);
    try {
      rpc.call();
      const prompt = await rpc.next();
      expect(prompt.method).toBe("elicitation/create");
      expect(prompt.params).toMatchObject(form);
      expect(prompt.params.mode).toBe(mode);
      rpc.send({ id: "unrelated", result: { action: "decline" } });
      rpc.send({ id: 2, method: "ping" });
      expect(await rpc.next()).toMatchObject({ id: 2, result: {} });
      rpc.send({ id: prompt.id, result: accepted });
      const reply = await rpc.next();
      expect(reply.id).toBe(1);
      expect(JSON.parse(reply.result.content[0].text)).toEqual(accepted);
    } finally { await rpc.close(); }
  });

  it.each([
    ["2025-11-25", {}],
    ["2025-11-25", { elicitation: { url: {} } }],
    ["2025-11-25", { elicitation: { form: false } }],
    ["2025-03-26", { elicitation: {} }],
  ] as const)("suppresses form requests for %s %j", async (version, capabilities) => {
    const rpc = await session(capabilities, version);
    try {
      rpc.call();
      expect(JSON.parse((await rpc.next()).result.content[0].text)).toEqual({ action: "unsupported" });
    } finally { await rpc.close(); }
  });

  it("serializes tool calls but discards late responses and client error details", async () => {
    const rpc = await session({ elicitation: {} });
    try {
      rpc.call();
      rpc.call(2);
      const first = await rpc.next();
      rpc.send({ id: first.id, error: { code: -1, message: "local diagnostic" } });
      const failed = await rpc.next();
      expect(failed.result.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain("local diagnostic");
      const second = await rpc.next();
      expect(second.id).not.toBe(first.id);
      rpc.send({ id: first.id, result: accepted });
      rpc.send({ id: second.id, result: { action: "decline" } });
      expect(JSON.parse((await rpc.next()).result.content[0].text)).toEqual({ action: "decline" });
    } finally { await rpc.close(); }
  });

  it("cancels the nested request and suppresses the cancelled tool result", async () => {
    const rpc = await session({ elicitation: {} });
    try {
      rpc.call();
      const first = await rpc.next();
      rpc.send({ method: "notifications/cancelled", params: { requestId: 1 } });
      expect(await rpc.next()).toMatchObject({ method: "notifications/cancelled", params: { requestId: first.id } });
      rpc.call(2);
      const second = await rpc.next();
      expect(second.method).toBe("elicitation/create");
      rpc.send({ id: second.id, result: { action: "cancel" } });
      expect((await rpc.next()).id).toBe(2);
    } finally { await rpc.close(); }
  });

  it("times out with a bounded public error", async () => {
    const rpc = await session({ elicitation: {} }, "2025-11-25", 30);
    try {
      rpc.call();
      const first = await rpc.next();
      expect(await rpc.next()).toMatchObject({ method: "notifications/cancelled", params: { requestId: first.id } });
      expect(await rpc.next()).toMatchObject({ id: 1, result: { isError: true } });
    } finally { await rpc.close(); }
  });

  it("aborts an open form when the transport disconnects", async () => {
    const aborted = vi.fn();
    const rpc = await session({ elicitation: {} }, "2025-11-25", 60_000, {
      ...tool, run(args, ctx) {
        ctx!.signal.addEventListener("abort", aborted);
        return tool.run(args, ctx);
      },
    });
    rpc.call();
    expect((await rpc.next()).method).toBe("elicitation/create");
    await rpc.close();
    expect(aborted).toHaveBeenCalledTimes(1);
  });
});
