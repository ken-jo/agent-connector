# Agent Connector Interactions for VS Code

This local desktop extension uses the Agent Connector SDK. Start from a trusted checkout with the repository dependencies installed. Run these commands at the repository root.

```sh
npm run build
npm --prefix extensions/vscode-interactions test
```

## Agent calls in VS Code

When the host exposes [language model tools](https://code.visualstudio.com/api/extension-guides/ai/tools), enable these tools in the agent's tool picker. The model or an explicit tool reference can open a native prompt in the same window.

- **#agentPreference** asks for a public preference. Choose a single item from a list, answer yes or no, or accept or decline a suggestion. Decisions are advisory only. No operation receives authorization from these answers.
- **#agentVaultSave** asks for a public alias and service. The local masked field collects the key and the tool returns only the outcome. Never supply the actual value in chat. This path requires no receiver window or separate terminal.

An example prompt is *Use #agentPreference to let me choose between Overview and Usage.* The agent can see the selected public label. Dismissing the dialog cancels the interaction.

## Cline and Kilo Code using local Manager MCP

In the target editor window run **Agent Connector → Receive Local Preferences** once. Use the same local OS account and Agent Connector data root for the editor and the Manager MCP process. Ask the agent to call `manager_usage` with `interactive` set to `true` and no period specified. If the MCP client supports forms, its own form takes priority. Otherwise the enabled window can show a native period picker, yes/no confirmation and approval. Cancelling the picker stops the flow. Only enable this receiver in a trusted window. A local process under your OS account can request a preference. Use **Stop Receiving Local Preferences** to release it.

This is an editor-level fallback. It depends on the agent calling Manager MCP. The Cline or Kilo chat provider does not need to call the VS Code language model tool API directly. The public receiver cannot enter a credential or access the Vault. Vault prompts have their own opt-in command.

## Command Palette

Use the Command Palette in the Extension Development Host.

- **Agent Connector → Try Approval**, **Try Selection** and **Try Confirmation** show example dialogs. They perform no external action.
- **Agent Vault → Add Key** asks for a public alias and a service, then opens a masked input. Enter the key only in that final field.
- **Agent Vault → Receive Local Save Requests** asks for confirmation before claiming the local Vault receiver. Keep the window open. The next local Vault MCP save request opens its password field in this window. A running Vault TUI or another receiving window must release the receiver first.
- **Agent Vault → Stop Receiving Save Requests** releases the receiver. Closing the window also stops it.

The extension and the requesting MCP process must use the same local OS account and Agent Connector data root. Any local Vault MCP process using this root can request input. Check the alias and service before typing. Storing a value leaves alias sharing off. You must trust the local extension host with input. Remote-only or web extension hosts are outside this integration.

## Testing

The default tests run headlessly using synthetic input and mock dialogs. The optional desktop smoke test opens VS Code with temporary profile and extension directories, disabled external extensions and in-memory editor secret storage. **macOS may still display a Keychain prompt. Only run this in a disposable OS account.** Explicitly opt in with `AC_ENABLE_VSCODE_UI_TEST=1 sh extensions/vscode-interactions/run-host-test.sh`. The test checks native QuickPick dismissal through a local Manager subprocess with no form capability, a palette command and VS Code's language model tool API. It does not require signing into a chat provider.

See the [VS Code manifest documentation](https://code.visualstudio.com/api/references/extension-manifest) and [VS Code API declarations](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.d.ts).
