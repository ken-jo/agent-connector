# Host dialogs

[주요 29개 호스트 실모델 검증 및 제약](FEATURED-INTERACTIONS.ko.md)

Use approval, selection and confirmation in a host that provides a dialog.
There is no background terminal requirement. This source preview supports
two integration paths. An extension can call its host's UI directly. An MCP
tool can request a form when the current client advertises that capability.

## Try it locally

Build the checkout with `npm ci` and `npm run build`. Keep the checkout in
place when extensions reference it.

| Host | Entry point | Verified on this machine |
|---|---|---|
| Oh My Pi | With the existing [OMP Vault extension](../connectors/omp-vault.mjs), restart OMP and run `/ac-interact`. For a temporary session use `omp -e ./connectors/omp-vault.mjs` only if the extension is not already loaded. | 19.6.0 interactive TUI, all three dialogs and cancellation |
| Pi | `pi -e ./connectors/pi-interactions.mjs` then `/ac-interact` | 1.10.0 isolated TUI, all three dialogs and cancellation |
| OpenCode v2 | Export the [TUI plugin](../connectors/opencode-interactions.ts) from a trusted project's `.opencode/plugins/agent-connector/tui.ts` using the absolute path example below. Restart and run `/ac-interact`. | 2.5.1 isolated TUI, all three dialogs and cancellation |
| VS Code desktop | [Extension setup](../extensions/vscode-interactions/README.md). Open the Command Palette and choose **Agent Connector** → **Try Approval**, **Try Selection** or **Try Confirmation**. | 1.149.0 development host, six commands and QuickPick dismissal. Modals tested with mocks. |

For OpenCode, replace the example path with your checkout path.

```ts
export { default } from "/absolute/path/to/agent-connector/connectors/opencode-interactions.ts";
```

The preview command only displays sample decisions. In OMP and Pi, the
`ac_choose` tool can ask for a public preference. A native extension does not
intercept unrelated MCP servers. Enable only extensions you trust. The VS Code
extension can also receive Vault save requests after you explicitly choose
**Agent Vault → Receive Local Save Requests**.

## Use a real connector

Register [Harness Manager or Agent Vault](LOCAL-MANAGER.md#connect-a-local-agent)
and restart the host after rebuilding. On a form-capable connection:

* Call `manager_usage` with `{"interactive":true}`. Choose a period, decide
  whether to include the per-host breakdown, and approve sending the report.
  Passing `days` skips the period selection. Choosing **No** on the breakdown
  gives totals only. Denying the final step stops the read. Existing calls
  without this option retain their original behavior. This is a report wizard,
  not a new access policy for the read-only Manager.
* Call `vault_request_save` with `{"alias":"work","provider":"ask"}` to select
  a service. The key goes into a separate [private input](PRIVATE-INPUT.md)
  surface. If no local receiver is active, Vault opens the browser. A host
  without forms returns `unavailable` for the interactive choice. A connector
  can still specify `generic` or `brave-search` directly.
* Vault permissions and one-time API and Brave Search approvals remain in the
  trusted local Vault window. A client can synthesize a form response. Never
  use a form as proof that a person authorized a sensitive operation.

## Editor receivers

For clients without form support, enable **Agent Connector → Receive Local Preferences**
in [VS Code](../extensions/vscode-interactions/README.md) or **Tools → Agent Connector:
Start Preference Dialogs** in a [JetBrains IDE](../extensions/jetbrains-interactions/README.md).
Use the same OS user and data root. The active receiver handles public Manager
questions for local clients. A connected editor can be a different window
from the one that sent the request. Stop the receiver when done.

Use `hostInteractions("agent-manager", context)` to prefer the negotiated
MCP form and route to the opt-in local receiver only when the form capability
is missing. `interactionSupport(hostId).editorReceiver` is available on the
resolved result and describes an integration path, not proof of installation.
The choice of receiver is independent from Vault key storage.

## SDK

The SDK exports `createInteractions`, `mcpInteractions` and
`interactionSupport`. The three operations return a discriminated status.
Only `accepted` includes a value. Other results are `declined`, `cancelled`,
`failed` and `unavailable`. Handle each outcome without silently retrying
through another UI. Keep prompts and choices public.

```ts
import { createInteractions } from "@ken-jo/agent-connector/sdk";

const ui = createInteractions({
  choose: (message, labels, signal) => ctx.ui.select(message, labels, { signal }),
});
const choice = await ui.select("Report format", ["Brief", "Detailed"]);
if (choice.status === "accepted") {
  const confirmed = await ui.confirm("Include host names?");
  if (confirmed.status === "accepted" || confirmed.status === "declined") {
    const approval = await ui.approve("Send this report to the agent?", { timeoutMs: 30_000 });
    if (approval.status === "accepted") {
      // Continue with choice.value and the confirmed level of detail.
    }
  }
}
```

The driver receives the message, labels, cancellation signal and operation
kind. Return an exact label, or undefined on dismissal. Preserve the negative
first option. Each instance allows one active dialog. The default SDK timeout
is 120 seconds. A transport can impose a shorter deadline.

```ts
import { mcpInteractions, interactionSupport } from "@ken-jo/agent-connector/sdk";

// In a tool handler, supply an elicit callback only after negotiating forms.
const ui = mcpInteractions(context);
const result = await ui.select("Choose a period", ["Today", "Last 7 days"], {
  signal: context.signal,
});
const support = await interactionSupport(hostId, context);
```

The callback takes `{message, requestedSchema}` and returns the client's
elicitation result. See [the Manager implementation](../src/manager/mcp.ts).
Our stdio transport supports the 2025-06-18 and 2025-11-25 form formats,
including legacy empty capability declarations. URL-only clients are excluded.
The transport waits up to 60 seconds per form. It processes pings, cancellation
and disconnects while awaiting a response. Each form requires a single
enumerated field. Invalid values and empty submissions fail closed.
See the [MCP elicitation specification](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation).

## Host coverage

The SDK reports a shipped extension binding separately from a negotiated MCP
form channel. A host ID alone cannot establish whether a specific session can
display forms. The following linked tables cover the 29 featured host IDs
and cite the sources and limitations for each.

* [Featured hosts · part 1](research/interaction-01.md)
* [Featured hosts · part 2](research/interaction-02.md)
* [Featured hosts · part 3](research/interaction-03.md)

[Local protocol probes](research/interaction-probes.md) cover installed CLIs.
Codex app-server processed all three forms with synthetic client replies.
Claude Code advertised forms in discovery. Discovery and interactive modes
can differ. The OMP extension works independently of its discovery handshake.
