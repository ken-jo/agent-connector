// OpenCode v2 resolves the TUI API inside the host. No server plugin is required.
import { Plugin } from "@opencode/plugin/tui";
import { createInteractions } from "../dist/sdk/index.js";

export function openCodeInteractions(dialog: Plugin.Context["ui"]["dialog"]) {
  return createInteractions({
    async choose(message, labels, signal, kind) {
      if (signal.aborted) return;
      const clear = () => dialog.clear();
      signal.addEventListener("abort", clear, { once: true });
      try {
        if (kind === "confirm") {
          const answer = await dialog.confirm({
            title: "Agent Connector",
            message,
            label: { cancel: labels[0], confirm: labels[1] },
          });
          return answer === true ? labels[1] : answer === false ? labels[0] : undefined;
        }
        // A selection dialog allows us to explicitly focus Deny on approvals.
        return await dialog.select({
          title: message,
          current: labels[0],
          options: labels.map(value => ({ title: value, value })),
        });
      } finally {
        signal.removeEventListener("abort", clear);
      }
    },
  });
}

export default Plugin.define({
  id: "agent-connector.interactions",
  setup({ ui, keymap }) {
    const dialogs = openCodeInteractions(ui.dialog);
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let active = false;

    async function run(input?: string) {
      if (active || signal.aborted) return;
      const mode = input?.trim() || undefined;
      if (mode !== undefined && mode !== "approve" && mode !== "select" && mode !== "confirm") {
        ui.toast.show({ message: "Use /ac-interact [approve|select|confirm]", variant: "warning" });
        return;
      }
      active = true;
      try {
        const steps = {
          approve: () => dialogs.approve("Demo only · Allow one preview of a sample report?", { signal }),
          select: () => dialogs.select("Demo only · Choose the report format", ["Brief", "Detailed"], { signal }),
          confirm: () => dialogs.confirm("Demo only · Finish this preview?", { signal }),
        };
        let format: string | undefined;
        const sequence: (keyof typeof steps)[] = mode ? [mode] : ["approve", "select", "confirm"];
        for (const step of sequence) {
          const result = await steps[step]();
          if (signal.aborted) return;
          if (result.status !== "accepted") {
            ui.toast.show({ message: `Preview ${result.status}.`, variant: "info" });
            return;
          }
          if (step === "select") format = result.value;
        }
        ui.toast.show({ message: format ? `Preview complete · ${format}` : "Preview complete.", variant: "success" });
      } finally {
        active = false;
      }
    }

    keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "agent-connector.interact",
        title: "Preview approval, selection and confirmation",
        group: "Agent Connector",
        palette: true,
        slash: { name: "ac-interact", arguments: true },
        run,
      }],
    }));
    return () => lifetime.abort();
  },
});
