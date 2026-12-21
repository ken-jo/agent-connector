# Agent Vault

Store API keys locally and approve individual agent actions. Run the Vault on its own or connect a local MCP host. Harness Manager is optional. This release candidate requires Node.js 22 or newer.

## Try a local build

From the repository root, run `npm ci`, `npm run build:vault` and `npm pack --workspace @ken-jo/agent-vault --ignore-scripts`. Build on macOS to include the universal device authentication helper. Install the resulting archive with `npm install -g ./ken-jo-agent-vault-0.1.0-rc.1.tgz`.

1. Run `agent-vault doctor` to check the native store and device verification without requesting authentication.
2. Run `agent-vault` to open the local UI. Keep its private link out of chat, logs and screenshots. Use `agent-vault add work-api` to create a storage-only entry in an interactive terminal. Enter the value only in the masked input.
3. Run `agent-vault config` to print a local registration using absolute paths for hosts with an `mcpServers` object. For other hosts, configure the stdio command `agent-vault-mcp` or `agent-vault mcp`. Register one server per host. Restart the host after updating.
4. Ask the agent to open Vault. Share an alias in that session's window. Approve each supported action separately, after reviewing the destination and exact request. Close the host to end its session.

## Private input in the host

Run `agent-vault extension omp` or `agent-vault extension pi` to print the absolute extension path. Load that file with the host's `-e` option. The extensions provide only `/vault-add` and `vault_save_local`. Use one extension per host, including any existing family extension. The MCP server remains responsible for sharing and approved actions. Always wait for the masked dialog before typing a key.

## What an agent receives

The six tools open Vault, request private entry, check status, list shared aliases, request approval and execute an approved action. There is no tool to retrieve a key or unlock the device. The optional `agent-vault tui` handles private input in a dedicated terminal. Only use trusted host extensions for in-host entry.

Storage-only items cannot authorize network requests. Brave Search is the example integration. Vault sends a search and its credential to the fixed Brave Search endpoint after approval. The host receives result titles and links. Approvals expire five minutes after request creation. Failed attempts also consume approval. Do not include secrets in aliases, tags or queries.

When `agent-vault doctor` reports `tlsVerification: false`, restore certificate verification in the host environment and restart its MCP server. Vault declines outbound actions while Node's TLS certificate checks are disabled. Local storage remains available.

## Local access and lifecycle

On macOS and supported Windows 11 desktops, unlock each process locally. The default five-minute window does not extend with polling. Choose 1, 5, 15, 30 or 60 minutes. Use `agent-vault lock` to invalidate sessions sharing this data path on their next check. The operating system chooses available verification methods. Linux requires Secret Service and secret-tool and has no additional Vault device lock in this version.

This is an application lock. The trusted boundary includes the OS account, local programs with access to its keystore, and any extension used for input. Older family versions do not enforce the lock. Update every host before relying on it. A headless host needs a trusted local UI for approval.

The default metadata directory is `~/.agent-connector/vault`. The family CLI and standalone package use the same OS user, service namespace and data root. Keep any `AGENT_CONNECTOR_DATA_DIR` override identical. Keys stay in the native keystore. Aliases, grants and activity are local metadata. There is no cross-device sync or key recovery from this index alone.

To remove the software, remove its MCP registrations and run `npm uninstall -g @ken-jo/agent-vault`. This leaves local data in place for other clients. To erase an entry, delete it in Vault before uninstalling. Revoke credentials with their issuer when retiring them.
