import { piPrompt, registerVaultInput } from "./vault-input.mjs";
export { piPrompt };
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
  registerVaultInput(pi, gate, getPrompt, addFromTerminal);
}

export default function register(pi) {
  const gate = { active: false };
  registerInteractions(pi, gate);
  registerVault(pi, gate, piPrompt);
}
