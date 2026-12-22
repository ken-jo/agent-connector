// Shared by the family extension and the standalone Vault extensions.
export function registerVaultInput(pi, gate, getPrompt, addFromTerminal) {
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
    description: "Save one simple API key in a masked terminal dialog. For SSH, account or database credentials or suggested details, use vault_request_save with prefill instead. Never ask for secrets in chat or poll for status.",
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
