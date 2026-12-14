import { registerModelTools } from "./model-tools.mjs";
import { createInteractions, listenForInteractions, listenForPrivateInput, vscodePrompt } from "../../dist/sdk/index.js";
import { inputMessages, saveFromPrompt } from "../../dist/vault/terminal.js";

// Cancel the editor's private input box when the originating MCP request ends.
async function withCancellation(vscode, signal, run) {
  if (signal?.aborted) return;
  const source = new vscode.CancellationTokenSource();
  const cancel = () => source.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await run(source.token);
    if (!signal?.aborted) return result;
  } finally {
    signal?.removeEventListener("abort", cancel);
    source.dispose();
  }
}

export function register(context, vscode, { listen = listenForPrivateInput, listenPublic = listenForInteractions, store } = {}) {
  const { window, commands } = vscode;
  const driver = {
    async choose(message, labels, signal, kind) {
      if (signal.aborted) return;
      if (kind === "select") {
        return withCancellation(vscode, signal, token =>
          window.showQuickPick(labels, { title: message, ignoreFocusOut: true }, token));
      }
      const items = labels.map(title => ({ title }));
      const picked = kind === "approve"
        ? await window.showWarningMessage(message, { modal: true }, ...items)
        : await window.showInformationMessage(message, { modal: true }, ...items);
      if (!signal.aborted) return picked?.title;
    },
  };
  const ui = createInteractions(driver);
  let publicReceiver;
  let receiver;
  let busy = false;
  const shutdown = new AbortController();
  const stop = () => {
    receiver?.close();
    receiver = undefined;
  };
  const stopPublic = () => {
    publicReceiver?.close();
    publicReceiver = undefined;
  };
  context.subscriptions.push({ dispose() { shutdown.abort(); stop(); stopPublic(); } });

  async function exclusive(run) {
    if (busy) return "busy";
    busy = true;
    try { return await run(); }
    catch { return "failed"; }
    finally { busy = false; }
  }
  function command(id, run) {
    context.subscriptions.push(commands.registerCommand("agentConnector." + id, async () => {
      const status = await exclusive(run);
      if (status === "busy") void window.showInformationMessage(inputMessages.busy);
      if (status === "failed") void window.showWarningMessage("The request could not be completed.");
      return status;
    }));
  }
  for (const kind of ["approve", "confirm", "select"]) {
    command(kind, async () => {
      const answer = kind === "approve" ? await ui.approve("Demo · Approve this sample action once?")
        : kind === "confirm" ? await ui.confirm("Demo · Continue with the example?")
        : await ui.select("Demo · Choose a view", ["Overview", "Usage", "Health"]);
      void window.showInformationMessage("Demo · " + (answer.value ?? answer.status));
      return answer;
    });
  }

  async function save({ alias, provider }, signal) {
    const prompt = vscodePrompt({
      showInputBox: options => withCancellation(vscode, signal, token => window.showInputBox(options, token)),
    });
    const status = await saveFromPrompt(alias, provider, prompt, store, signal);
    if (!shutdown.signal.aborted) void window.showInformationMessage(inputMessages[status]);
    return status;
  }
  registerModelTools(context, vscode, { ui, exclusive, save, signal: shutdown.signal });
  // Separate, explicitly enabled channel. Public questions cannot invoke Vault.
  command("managerStart", async () => {
    if (publicReceiver) return "active";
    try {
      publicReceiver = await listenPublic("agent-manager", {
        async choose(message, labels, signal, kind) {
          if (busy || shutdown.signal.aborted) throw Error();
          busy = true;
          try { return await driver.choose("Harness Manager · Public preference only · " + message, labels, signal, kind); }
          finally { busy = false; }
        },
      });
      if (shutdown.signal.aborted) { stopPublic(); return "cancelled"; }
      void window.showInformationMessage("This window now receives local Harness Manager preferences. Use Stop Receiving Local Preferences to stop.");
      return "active";
    } catch {
      void window.showWarningMessage("Could not start the preference receiver. Check whether another window is receiving requests.");
      return "unavailable";
    }
  });
  context.subscriptions.push(commands.registerCommand("agentConnector.managerStop", () => {
    stopPublic();
    void window.showInformationMessage("Harness Manager preference receiver stopped.");
  }));
  command("vaultAdd", async () => {
    const alias = await window.showInputBox({ title: "Agent Vault · Public alias only", prompt: "Enter a label such as work-api. Never type the key here." });
    if (!alias) return "cancelled";
    const provider = await window.showQuickPick(["generic", "brave-search"], { title: "Agent Vault · Choose a service" });
    return provider ? save({ alias, provider }, shutdown.signal) : "cancelled";
  });
  command("vaultStart", async () => {
    if (receiver) return "active";
    const decision = await ui.confirm("Receive private key prompts from local Vault MCP sessions in this window?");
    if (decision.status !== "accepted" || shutdown.signal.aborted) return decision.status;
    try {
      receiver = await listen("agent-vault", (request, signal) => exclusive(() => save(request, signal)));
      if (shutdown.signal.aborted) { stop(); return "cancelled"; }
      void window.showInformationMessage("Agent Vault is receiving local save requests in this window.");
      return "active";
    } catch {
      void window.showWarningMessage("Could not start Agent Vault. Check whether a terminal or another window is already receiving requests.");
      return "unavailable";
    }
  });
  // Stopping a receiver must work while a private input is open.
  context.subscriptions.push(commands.registerCommand("agentConnector.vaultStop", () => {
    stop();
    void window.showInformationMessage("Agent Vault receiver stopped.");
  }));
}
