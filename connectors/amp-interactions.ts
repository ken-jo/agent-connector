// Load from a trusted local Amp plugin after building the checkout.
// https://ampcode.com/docs/plugin-api — PluginDialogOptions, PluginUI
import type { PluginAPI } from "@ampcode/plugin";
import { createInteractions } from "../dist/sdk/index.js";
import { addFromTerminal } from "../dist/vault/terminal.js";

const human = { requireHuman: true, skipIfUnwatched: true };
type Dialogs = {
  select(options: typeof human & { title: string; options: string[]; allowOther: false }): Promise<string | undefined>;
  confirm(options: typeof human & { title: string; confirmButtonText: string }): Promise<boolean>;
};

function interactions(ui: Dialogs) {
  return createInteractions({
    async choose(title, options, signal, kind) {
      if (signal.aborted) return;
      if (kind === "select") return ui.select({ ...human, title, options, allowOther: false });
      const yes = await ui.confirm({ ...human, title, confirmButtonText: options[1]! });
      return yes === true ? options[1] : yes === false ? options[0] : undefined;
    },
  });
}

export default function register(amp: PluginAPI) {
  let active = false;
  amp.registerCommand("ac-interact", {
    title: "Preview interaction dialogs",
    category: "agent-connector",
    description: "Try approval, selection and confirmation without making changes.",
  }, async ctx => {
    if (active) return;
    active = true;
    try {
      const ui = interactions(ctx.ui);
      const approval = await ui.approve("Demo only · Allow one preview of a sample report?");
      if (approval.status !== "accepted") return;
      const style = await ui.select("Demo only · Report format", ["Brief", "Detailed"]);
      if (style.status !== "accepted") return;
      const confirmation = await ui.confirm("Demo only · Finish this preview?");
      if (confirmation.status === "accepted") await ctx.ui.notify("Preview complete · " + style.value);
    } finally {
      active = false;
    }
  });

  // Amp secret fields are owner-only. Keep Vault entry out of the model tool surface.
  amp.registerCommand("vault-add", {
    title: "Save a generic key to Agent Vault",
    category: "agent-connector",
    description: "Enter a public alias, then type the key only in the private dialog.",
  }, async ctx => {
    if (active) return;
    active = true;
    try {
      const alias = await ctx.ui.input({ ...human, title: "Public alias only · Never enter a key here" });
      if (!alias) return;
      const message = await addFromTerminal(alias, "generic", title =>
        ctx.ui.input({ ...human, title, secret: true }));
      await ctx.ui.notify(message);
    } catch {
      await ctx.ui.notify("Could not complete Vault entry.");
    } finally {
      active = false;
    }
  });

  amp.registerTool({
    name: "ac_choose",
    title: "Choose a public preference",
    description: "Ask a human to select a public preference. Never use for secrets, permissions or approval.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        question: { type: "string" },
        choices: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 50 },
      },
      required: ["question", "choices"],
    },
    async execute(input, ctx) {
      if (active) return JSON.stringify({ status: "unavailable" });
      if (typeof input.question !== "string" || !Array.isArray(input.choices) ||
          input.choices.some(item => typeof item !== "string")) return JSON.stringify({ status: "failed" });
      active = true;
      try {
        return JSON.stringify(await interactions(ctx.ui).select("Preference · " + input.question, input.choices, { signal: ctx.signal }));
      } finally {
        active = false;
      }
    },
  });
}
