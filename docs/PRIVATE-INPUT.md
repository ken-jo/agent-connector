# Private input for connector authors

The SDK separates a request for an input from the trusted code that displays
the prompt and saves the value. Use a fixed connector ID on both sides.
Keep the alias and provider public. Never accept a credential as a tool argument.
The following examples use the current source build.

## Choose an integration

`await privateInputSupport(hostId)` returns the adapter's declared paths, or
`undefined` for an unknown host. It does not probe a running extension.

| Path | Requirement |
|---|---|
| Local Vault MCP and a separate `vault tui` terminal | A local stdio host. JetBrains Copilot needs manual registration. |
| Independent `vault add work-api` | Any interactive user terminal, including alongside Pi and Android Studio |
| Pi dialog | Load the bundled Pi extension. Its custom TUI masks typing and paste. |
| OMP dialog | Load the bundled OMP extension in interactive OMP 19.6.0 |
| VS Code password input | Call the SDK driver from your local VS Code extension. The SDK does not install a VSIX |

Pi has no native MCP registration in this project. Android Studio's adapter
accepts remote transports only. A remote server cannot reach a different
machine's local receiver. For users, see [Vault setup](LOCAL-MANAGER.md#private-terminal-input).

## Run a receiver in a dedicated user terminal

This example allows a single known destination. In a production UI, identify
the destination clearly and confirm before replacing an existing credential.

```ts
import {
  capturePrivateInput, listenForPrivateInput, openSecretStore, terminalPrompt,
} from "@ken-jo/agent-connector/sdk";

const connectorId = "weather";
const store = openSecretStore({ connectorId });
const receiver = await listenForPrivateInput(connectorId, async (request, signal) => {
  if (request.alias !== "weather" || request.provider !== "generic") return "failed";
  return capturePrivateInput({
    label: "Weather API key",
    prompt: terminalPrompt,
    signal,
    save(value) { store.set("API_KEY", value); },
  });
});
process.once("SIGINT", () => receiver.close());
```

## Request input from the local connector

```ts
import { requestPrivateInput } from "@ken-jo/agent-connector/sdk";

const outcome = await requestPrivateInput("weather", {
  alias: "weather", provider: "generic",
});
```

Only public metadata and a fixed outcome travel over the loopback connection.
The receiver writes the credential. A user-private file under the data root
contains temporary connection information. Keep it out of logs and chat.
This assumes trusted local code under the same OS account. A name in a
request is not proof of who sent it. A receiver processes one prompt at a time.
Only `unavailable` permits choosing another UI. Respect cancellation and busy
responses. Close the receiver on shutdown and forward cancellation signals.

## Embed the prompt

Pass `ompPrompt(ctx)` in an interactive OMP extension, or
`vscodePrompt(vscode.window)` in a local VS Code extension, as the
`prompt` argument to `capturePrivateInput`. Check for an undefined OMP
driver before prompting. Other hosts can supply a `MaskedPrompt` callback
backed by a verified private field. An abort prevents saving a late result.
Treat the host process and loaded extensions as trusted when embedding.

Vault checks for a receiver on every save. Labels for terminal routing start
with a letter or number and may contain spaces, dots, underscores and hyphens
(up to 96 characters). Other labels use the browser. Short requests return
the outcome immediately. After eight seconds the MCP tool returns a pending
request ID. Use `vault_request_status` to check it. Terminal input expires
within five minutes. Sharing, rotation and search approvals remain in the
browser. Agents can find the alias of a terminal save, but the first use still asks you.

## Public choices and approvals

See [Host dialogs](INTERACTIONS.md) for SDK decisions and native extension setup.
The public form API never accepts a secret.
