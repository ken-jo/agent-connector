/** Non-secret interaction primitives for trusted extensions and MCP form clients. */
export type InteractionKind = "approve" | "confirm" | "select";
export type InteractionResult =
  | { status: "accepted"; value: string }
  | { status: "declined" | "cancelled" | "unavailable" | "failed" };
export interface InteractionOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface InteractionDriver {
  choose(message: string, labels: string[], signal: AbortSignal, kind: InteractionKind):
    PromiseLike<string | undefined>;
}

const validText = (s: string, max: number) => typeof s === "string" &&
  s.length > 0 && s.length <= max && s.trim() === s && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);

/** Negative choices come first. Never treat dismissal, timeout or a malformed reply as consent. */
export function createInteractions(driver?: InteractionDriver) {
  let active = false;
  async function ask(kind: InteractionKind, message: string, labels: readonly string[],
    { signal, timeoutMs = 120_000 }: InteractionOptions = {}): Promise<InteractionResult> {
    if (signal?.aborted) return { status: "cancelled" };
    if (!driver) return { status: "unavailable" };
    if (active || !validText(message, 1024) || !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1 || timeoutMs > 300_000 || !Array.isArray(labels) ||
        labels.length < 2 || labels.length > 50) return { status: "failed" };
    const choices = [...labels];
    if (!choices.every(s => validText(s, 128)) ||
        new Set(choices.map(s => s.normalize("NFKC"))).size !== choices.length) return { status: "failed" };
    const controller = new AbortController();
    const abort = () => controller.abort();
    const cancel = new Promise<undefined>(resolve =>
      controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    active = true;
    try {
      const value = await Promise.race([driver.choose(message, [...choices], controller.signal, kind), cancel]);
      if (controller.signal.aborted || value === undefined) return { status: "cancelled" };
      if (!choices.includes(value)) return { status: "failed" };
      if (kind !== "select" && value === choices[0]) return { status: "declined" };
      return { status: "accepted", value };
    } catch {
      return { status: controller.signal.aborted ? "cancelled" : "failed" };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      active = false;
    }
  }
  return {
    approve: (message: string, options?: InteractionOptions) =>
      ask("approve", message, ["Deny", "Approve once"], options),
    confirm: (message: string, options?: InteractionOptions) =>
      ask("confirm", message, ["No", "Yes"], options),
    select: (message: string, choices: readonly string[], options?: InteractionOptions) =>
      ask("select", message, choices, options),
  };
}

export interface FormClient {
  elicit?: (params: { message: string; requestedSchema: Record<string, unknown> }) => Promise<unknown>;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Supply elicit only after negotiating the form capability. This never sends a free-text field. */
export function mcpInteractions(client?: FormClient) {
  if (!client?.elicit) return createInteractions();
  const elicit = client.elicit.bind(client);
  return createInteractions({
    async choose(message, labels, _signal, kind) {
      const reply = await elicit({
        message,
        requestedSchema: {
          type: "object",
          properties: {
            choice: { type: "string", title: kind === "approve" ? "Approval" :
              kind === "confirm" ? "Confirmation" : "Selection", enum: labels },
          },
          required: ["choice"],
        },
      });
      if (!record(reply)) throw Error();
      if (reply.action === "cancel") return undefined;
      if (reply.action === "decline") return kind === "select" ? undefined : labels[0];
      if (reply.action !== "accept" || !record(reply.content) || Object.keys(reply.content).length !== 1 ||
          typeof reply.content.choice !== "string") throw Error();
      return reply.content.choice;
    },
  });
}
