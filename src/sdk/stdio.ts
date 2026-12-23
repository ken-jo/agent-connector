import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { resolveOwnVersion } from "../core/version.js";

export interface McpInteractionContext {
  signal: AbortSignal;
  /** Optional public form channel. Never use this for credential entry. */
  elicit?: (params: { message: string; requestedSchema: Record<string, unknown> }) => Promise<unknown>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  /** Validate domain-specific constraints here. Return only agent-safe data. */
  run(args: Record<string, unknown>, context?: McpInteractionContext): unknown | Promise<unknown>;
}

/** Only explicitly public messages may cross the agent boundary. */
export class McpError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_LINE = 128 * 1024;

// Read bytes, not individual UTF-8 chunks. Discard overlong lines to the next newline.
async function* frames(input: Readable) {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start);
      const fragment = bytes.subarray(start, end < 0 ? bytes.length : end);
      size += fragment.length;
      if (size <= MAX_LINE) parts.push(fragment);
      if (end < 0) break;
      if (size) yield size > MAX_LINE ? null : Buffer.concat(parts).toString("utf8");
      size = 0;
      parts = [];
      start = end + 1;
    }
  }
  if (size) yield size > MAX_LINE ? null : Buffer.concat(parts).toString("utf8");
}

function validArgs(schema: Record<string, unknown>, args: Record<string, unknown>): boolean {
  const fields = record(schema.properties) ? schema.properties : {};
  if (Array.isArray(schema.required) && schema.required.some(k => !Object.hasOwn(args, k))) return false;
  return Object.entries(args).every(([k, v]) => {
    if (!Object.hasOwn(fields, k)) return schema.additionalProperties !== false;
    const field = fields[k];
    if (!record(field)) return false;
    if (Array.isArray(field.enum) && !field.enum.includes(v)) return false;
    if (field.type === "integer") return Number.isSafeInteger(v);
    if (field.type === "array") return Array.isArray(v);
    if (field.type === "object") return record(v);
    return !field.type || typeof v === field.type;
  });
}

type FormMode = "legacy" | "form";
function formMode(params: Record<string, unknown>): FormMode | undefined {
  const elicitation = record(params.capabilities) && params.capabilities.elicitation;
  if (!record(elicitation)) return;
  // Both protocol revisions treat {} as form support. URL-only is distinct.
  if (Object.keys(elicitation).length && !record(elicitation.form)) return;
  if (params.protocolVersion === "2025-06-18") return "legacy";
  if (params.protocolVersion === "2025-11-25") return "form";
}

type Send = (message: object) => Promise<void>;

/** Server-initiated requests have a separate ID namespace from client calls. */
class Forms {
  private sequence = 0;
  private readonly pending = new Map<string, (response?: Record<string, unknown>) => void>();

  constructor(private readonly send: Send, private readonly timeoutMs: number) {}

  receive(message: Record<string, unknown>) {
    if (typeof message.id === "string") this.pending.get(message.id)?.(message);
  }

  bind(mode: FormMode, signal: AbortSignal): NonNullable<McpInteractionContext["elicit"]> {
    return ({ message, requestedSchema }) => new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new McpError("Interaction cancelled."));
      const id = "ac-form-" + ++this.sequence;
      const finish = (response?: Record<string, unknown>) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        if (response && !("error" in response) && record(response.result)) resolve(response.result);
        else reject(new McpError("Interaction did not complete."));
      };
      const cancel = () => {
        finish();
        void this.send({ method: "notifications/cancelled", params: { requestId: id } }).catch(() => {});
      };
      const timer = setTimeout(cancel, this.timeoutMs);
      this.pending.set(id, finish);
      signal.addEventListener("abort", cancel, { once: true });
      const params = { message, requestedSchema, ...(mode === "form" ? { mode } : {}) };
      void this.send({ id, method: "elicitation/create", params }).catch(() => finish());
    });
  }
}

/** Serialize tool mutations while reading pings, cancellations and nested form replies immediately. */
export async function serveStdio(
  name: string,
  tools: readonly McpTool[],
  { input = process.stdin, output = process.stdout, version = resolveOwnVersion(), elicitationTimeoutMs = 60_000 }:
    { input?: Readable; output?: Writable; version?: string; elicitationTimeoutMs?: number } = {},
): Promise<void> {
  const serverInfo = { name, version };
  let initialized = false;
  let mode: FormMode | undefined;
  let connected = true;
  async function send(message: object) {
    const line = JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
    if (!output.write(line)) await once(output, "drain");
  }
  const forms = new Forms(message => connected ? send(message) : Promise.resolve(), elicitationTimeoutMs);
  const reply = (id: unknown, body: object) => send({ id, ...body });
  const fail = (id: unknown, code: number, message: string) => reply(id, { error: { code, message } });
  const calls = new Set<{ id: unknown; controller: AbortController; cancelled: boolean }>();
  let queue = Promise.resolve();

  async function receive(line: string | null) {
    if (line === null) return fail(null, -32600, "Request too large");
    if (!line.trim()) return;
    let msg: unknown;
    try { msg = JSON.parse(line); }
    catch { return fail(null, -32700, "Parse error"); }
    if (!record(msg) || msg.jsonrpc !== "2.0") return fail(null, -32600, "Invalid request");
    if (!("method" in msg) && ("result" in msg || "error" in msg)) {
      forms.receive(msg);
      return;
    }
    if (typeof msg.method !== "string") return fail(null, -32600, "Invalid request");
    const { id, method, params = {} } = msg;
    if (id === undefined) {
      if (method === "notifications/cancelled" && record(params)) {
        for (const call of calls) {
          if (call.id !== params.requestId) continue;
          call.cancelled = true;
          call.controller.abort();
        }
      }
      return;
    }
    if (typeof id !== "string" && !Number.isSafeInteger(id)) {
      await fail(null, -32600, "Invalid request id");
    } else if (!record(params)) {
      await fail(id, -32602, "Invalid params");
    } else if (method === "initialize") {
      initialized = true;
      mode = formMode(params);
      const protocolVersion = versions.find(v => v === params.protocolVersion) ?? versions[0];
      await reply(id, { result: { protocolVersion, capabilities: { tools: {} }, serverInfo } });
    } else if (method === "ping") {
      await reply(id, { result: {} });
    } else if (!initialized) {
      await fail(id, -32002, "Initialize the server first");
    } else if (method === "tools/list") {
      await reply(id, { result: { tools: tools.map(({ name, description, inputSchema, annotations }) =>
        ({ name, description, inputSchema, annotations })) } });
    } else if (method === "tools/call") {
      const tool = tools.find(t => t.name === params.name);
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!tool || !record(args) || !validArgs(tool.inputSchema, args)) {
        return fail(id, -32602, "Unknown tool or invalid arguments");
      }
      if (calls.size >= 100) return fail(id, -32000, "Too many pending calls");
      const call = { id, controller: new AbortController(), cancelled: false };
      const { signal } = call.controller;
      const context: McpInteractionContext = { signal };
      if (mode) context.elicit = forms.bind(mode, signal);
      calls.add(call);
      queue = queue.then(async () => {
        if (call.cancelled) return;
        let text: string;
        let isError = false;
        try { text = JSON.stringify(await tool.run(args, context) ?? null); }
        catch (error) {
          text = error instanceof McpError ? error.message : "Local operation failed";
          isError = true;
        }
        if (!call.cancelled) await reply(id, { result: { content: [{ type: "text", text }], isError } });
      }).finally(() => {
        calls.delete(call);
        call.controller.abort();
      });
    } else {
      await fail(id, -32601, "Method not found");
    }
  }

  try {
    for await (const line of frames(input)) await receive(line);
  } finally {
    connected = false;
    for (const call of calls) call.controller.abort();
    await queue;
  }
}
