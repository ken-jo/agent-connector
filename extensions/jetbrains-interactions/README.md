# Agent Connector Preferences for JetBrains

This optional IDE plugin brings local Harness Manager **public choices** to Android Studio and JetBrains IDEs with GitHub Copilot. It runs in the IDE, independently of Copilot. It registers no Copilot tools, sends no text to an agent, and provides no private input, Vault operations or access grants. Only use it for non-sensitive preferences.

## Build and check

From the agent-connector root, build the SDK with `npm run build`. Then run:

```sh
cd extensions/jetbrains-interactions
./build.sh
node --test test.mjs
```

The default compiler is the bundled JBR 17 under Android Studio on macOS. For other layouts, set `IDE_HOME` to the IDE directory containing `lib` and `JDK_HOME` to a Java 17+ JDK. The plugin targets IntelliJ Platform build 222 onward with Java 17+. Compilation against Android Studio and a synthetic stdio test do not establish live behavior in either IDE.

## Opt in

1. Install `dist/agent-connector-preferences.zip` using **Settings → Plugins → Install Plugin from Disk**. Restart the IDE if prompted.
2. In an open project, choose **Tools → Agent Connector: Start Preference Dialogs**. Select a trusted built agent-connector checkout, then your Node.js executable (18.17+). Review both absolute paths. The selected SDK is executable code. The plugin never infers a checkout from the open project or persists your choices.
3. Use the same local OS account and Agent Connector data directory as Harness Manager. One window at a time can receive questions for `agent-manager`. If another receiver is active, stop it before starting this one.
4. Select one label or use the explicit negative button. Escape, closing the dialog and timeouts cancel the request. **Tools → Agent Connector: Stop Preference Dialogs** or closing the project ends the helper and dismisses the prompt.

The packaged helper calls `listenForInteractions("agent-manager", driver)`. It accepts only the SDK's fixed approval, confirmation and selection formats. IDE replies contain a question number and a choice index. A local same-user question does not establish the caller's identity. Never treat a choice as authority to disclose information, run commands or change access.

For a manual smoke test, start the receiver and run this from the same trusted checkout:

```sh
node --input-type=module -e 'import { requestInteraction } from "./dist/sdk/index.js"; console.log(await requestInteraction("agent-manager", "select", "Choose a view", ["Overview", "Usage"]))'
```

Confirm that choosing Usage returns the matching value. Repeat with Escape and expect cancellation. Stop the receiver and expect an unavailable result if no other window is listening.
