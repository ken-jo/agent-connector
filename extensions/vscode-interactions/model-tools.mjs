// A native decision is advisory. Never use an answer as an authorization grant.
function preference(ui, input, signal) {
  const { kind, message, choices } = input;
  if (typeof message !== "string" || !message.trim() || message.length > 240 ||
      Object.keys(input).some(key => !["kind", "message", "choices"].includes(key))) return { status: "failed" };
  const title = "Agent preference only · " + message;
  const options = { signal };
  if (kind === "select") {
    if (!Array.isArray(choices) || choices.length > 10 ||
        choices.some(label => typeof label !== "string" || label.length > 64 || label.includes("$("))) return { status: "failed" };
    return ui.select(title, choices, options);
  }
  if (choices !== undefined) return { status: "failed" };
  if (kind === "approve") return ui.approve(title, options);
  if (kind === "confirm") return ui.confirm(title, options);
  return { status: "failed" };
}

export function registerModelTools(context, vscode, { ui, exclusive, save, signal }) {
  if (!vscode.lm?.registerTool || !vscode.LanguageModelToolResult || !vscode.LanguageModelTextPart) return;
  function register(name, handler) {
    const result = value => new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(typeof value === "string" ? { status: value } : value)),
    ]);
    context.subscriptions.push(vscode.lm.registerTool(name, {
      async invoke({ input }, token) {
        if (token.isCancellationRequested || signal.aborted) return result("cancelled");
        if (!input || typeof input !== "object" || Array.isArray(input)) return result("failed");
        const controller = new AbortController();
        const stop = () => controller.abort();
        const listener = token.onCancellationRequested(stop);
        signal.addEventListener("abort", stop, { once: true });
        try {
          return result(await exclusive(() => handler(input, controller.signal)));
        } finally {
          signal.removeEventListener("abort", stop);
          listener.dispose();
        }
      },
    }));
  }
  register("agentConnector_preference", (input, abort) => preference(ui, input, abort));
  register("agentConnector_vaultSave", (input, abort) => {
    if (Object.keys(input).some(key => !["alias", "provider"].includes(key))) return "failed";
    return save(input, abort);
  });
}
