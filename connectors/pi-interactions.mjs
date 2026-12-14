// Load directly with pi -e. The OMP extension shares the same command and tool.
import { createInteractions } from "../dist/sdk/index.js";
import { addFromTerminal } from "../dist/vault/terminal.js";

const USAGE = "Use /ac-interact [approve|select|confirm]";
const TITLES = ["Brief", "Detailed"];
const unavailable = { status: "unavailable" };

function nativeUI(ctx) {
  if (!ctx.hasUI || ctx.mode !== "tui" || typeof ctx.ui?.select !== "function") return;
  return createInteractions({
    choose: (message, labels, signal) => ctx.ui.select(message, labels, { signal }),
  });
}

export function registerInteractions(pi, gate) {
  pi.registerCommand("ac-interact", {
    description: "Preview native approval, selection and confirmation dialogs. No changes are made.",
    async handler(args, ctx) {
      const mode = args.trim();
      if (mode && !["approve", "select", "confirm"].includes(mode)) return ctx.ui.notify(USAGE, "warning");
      const ui = nativeUI(ctx);
      if (!ui || gate.active) return ctx.ui.notify("Open an idle interactive terminal to preview dialogs.", "warning");
      gate.active = true;
      try {
        const steps = {
          approve: () => ui.approve("Demo only · Allow one preview of a sample report?"),
          select: () => ui.select("Demo only · Choose the report format", TITLES),
          confirm: () => ui.confirm("Demo only · Finish this preview?"),
        };
        let format;
        for (const step of mode ? [mode] : Object.keys(steps)) {
          const result = await steps[step]();
          if (result.status !== "accepted") return ctx.ui.notify(`Preview ${result.status}.`, "info");
          if (step === "select") format = result.value;
        }
        ctx.ui.notify(format ? `Preview complete · ${format}` : "Preview complete.", "info");
      } finally {
        gate.active = false;
      }
    },
  });

  // The model can request a non-sensitive preference, never an authorization.
  const z = pi.zod;
  pi.registerTool({
    name: "ac_choose",
    label: "Choose a preference",
    description: "Ask for one public preference in the local TUI. Do not use for credentials, permissions or authorizing actions.",
    parameters: z ? z.object({ question: z.string(), choices: z.array(z.string()) }).strict() : {
      type: "object", additionalProperties: false, required: ["question", "choices"],
      properties: { question: { type: "string" }, choices: { type: "array", items: { type: "string" } } },
    },
    async execute(_id, { question, choices }, signal, _update, ctx) {
      const ui = nativeUI(ctx);
      let result = unavailable;
      if (ui && !gate.active) {
        gate.active = true;
        try {
          result = await ui.select(`Preference · ${question}`, choices, { signal });
        } finally {
          gate.active = false;
        }
      }
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
    },
  });
}

export function registerVault(pi, gate, getPrompt) {
  const z = pi.zod;
  async function save(ctx, alias, provider, signal) {
    const prompt = getPrompt(ctx);
    if (!prompt) return "Interactive TUI required. Use vault_request_save for browser entry.";
    if (gate.active) return "Another prompt is active.";
    gate.active = true;
    try {
      return await addFromTerminal(alias, provider, prompt, undefined, signal);
    } finally {
      gate.active = false;
    }
  }

  pi.registerCommand("vault-add", {
    description: "Save a key privately. /vault-add <public-alias> [generic|brave-search] · never type a key here",
    async handler(args, ctx) {
      const [alias, provider = "generic", ...extra] = args.trim().split(/\s+/);
      if (!alias || extra.length) return ctx.ui.notify("Use /vault-add <public-alias> [generic|brave-search]", "warning");
      const result = await save(ctx, alias, provider);
      ctx.ui.notify(result, result.startsWith("Saved") ? "info" : "warning");
    },
  });

  pi.registerTool({
    name: "vault_save_local",
    label: "Agent Vault · Private input",
    description: "Preferred for saving an API key in an interactive terminal. Opens a masked terminal dialog and returns final status. Supply a public alias only. Never ask for a key in chat or poll for status.",
    parameters: z ? z.object({ alias: z.string(), provider: z.enum(["generic", "brave-search"]).optional() }).strict() : {
      type: "object", additionalProperties: false, required: ["alias"],
      properties: { alias: { type: "string" }, provider: { type: "string", enum: ["generic", "brave-search"] } },
    },
    async execute(_id, { alias, provider = "generic" }, signal, _update, ctx) {
      const text = await save(ctx, alias, provider, signal);
      return { content: [{ type: "text", text }], details: {} };
    },
  });
}

// Pi 1.10.0 has no secret flag on ui.input. A dedicated component avoids
// the editor, its history and the global kill ring. Only completion crosses
// the custom UI callback boundary. The value stays in this local closure.
export function piPrompt(ctx) {
  if (ctx.mode !== "tui" || !ctx.hasUI || typeof ctx.ui?.custom !== "function") return;
  return async (label, signal) => {
    if (signal?.aborted) return;
    let value = "";
    const accepted = await ctx.ui.custom((tui, _theme, bindings, done) => {
      let closed = false;
      function finish(ok) {
        if (closed) return;
        closed = true;
        signal?.removeEventListener("abort", cancel);
        if (!ok) value = "";
        done(ok);
      }
      const cancel = () => finish(false);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) queueMicrotask(cancel);
      return {
        render(width) {
          const size = Math.max(1, Math.floor(width / 2));
          // Every code point in a validated label fits in at most two columns.
          const title = Array.from(label);
          const lines = [];
          while (title.length) lines.push(title.splice(0, size).join(""));
          return [...lines, "•".repeat(Math.min(size, value.length)),
            "Enter to save · Esc to cancel".slice(0, size)];
        },
        handleInput(data) {
          if (closed) return;
          if (data === "\x03" || data === "\x1b" || bindings.matches(data, "tui.select.cancel")) return cancel();
          if (data === "\r" || bindings.matches(data, "tui.select.confirm")) return finish(!!value);
          if (data === "\x7f" || data === "\b") value = Array.from(value).slice(0, -1).join("");
          else if (data === "\x15") value = "";
          else {
            const paste = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
            const text = paste ? data.slice(6, -6) : data;
            if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) || value.length + text.length > 8192) {
              if (paste || !data.startsWith("\x1b")) cancel();
              return;
            }
            value += text;
          }
          tui.requestRender();
        },
        invalidate() {},
        dispose() { signal?.removeEventListener("abort", cancel); },
      };
    });
    if (accepted && !signal?.aborted) return value;
  };
}

export default function register(pi) {
  const gate = { active: false };
  registerInteractions(pi, gate);
  registerVault(pi, gate, piPrompt);
}
