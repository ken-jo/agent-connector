# Agent Vault

Store API keys, tokens, SSH logins, web accounts and database credentials. Generate verification codes locally and approve individual agent actions. Run the Vault on its own or connect a local MCP host. Harness Manager is optional. This release candidate requires Node.js 22 or newer.

## Try a local build

From the repository root, run `npm ci`, `npm run build:vault` and `npm pack --workspace @ken-jo/agent-vault --ignore-scripts`. Install the resulting archive with `npm install -g ./ken-jo-agent-vault-0.1.0-rc.6.tgz`. The same archive works across platforms.

1. Run `agent-vault doctor` to check the native store and device verification without requesting authentication.
2. Run `agent-vault` to open the local UI. Its private link works once, for five minutes. Reloading the page is fine. If the same link is opened in a second page, at any time, Vault ends that session and withdraws pending requests and approvals. Run the command again for a new link. Keep the link out of chat, logs and screenshots. Use `agent-vault add work-api` to create a storage-only entry in an interactive terminal. Enter the value only in the masked input.
3. Run `agent-vault config` to print a local registration using absolute paths for hosts with an `mcpServers` object. For other hosts, configure the stdio command `agent-vault-mcp` or `agent-vault mcp`. Register one server per host. Restart the host after updating.
4. Ask the agent to open Vault. Share an alias in that session's window. Approve each supported action separately, after reviewing the destination and exact request. Close the host to end its session.

## Install as a plugin

The package folder is also a plugin for Claude Code and for hosts that read [Agent Plugins](https://agent-plugins.org), such as Codex. The host starts the MCP server from its own plugin folder, so step 3 above is not needed. After installing the archive, add its folder as a marketplace.

```sh
VAULT="$(npm root -g)/@ken-jo/agent-vault"
# Claude Code
claude plugin marketplace add "$VAULT"
claude plugin install agent-vault@ken-jo
# Codex
codex plugin marketplace add "$VAULT"
codex plugin add agent-vault@ken-jo
```

Node.js 22 or newer must be on the host's `PATH`. Restart the host afterwards. If the host already has an Agent Vault server, including one added by Agent Connector, remove that registration first so the tools are not listed twice. On macOS and Windows, every installation uses the same local data and OS keystore unless you set `AGENT_CONNECTOR_DATA_DIR`. Removing the plugin leaves saved entries in place.

Codex does not pass desktop, keystore session or `AGENT_CONNECTOR_DATA_DIR` variables to plugin servers. On Linux, approval windows cannot open from the Codex plugin. If you use Linux, or set `AGENT_CONNECTOR_DATA_DIR` on any system, register the server in `~/.codex/config.toml` instead of installing the plugin.

```toml
[mcp_servers.agent-vault]
command = "agent-vault-mcp"
env_vars = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "AGENT_CONNECTOR_DATA_DIR"]
```

### Mac setup

The first `agent-vault doctor` or device authentication compiles the bundled Objective-C source with Apple's tools and signs the helper locally. No installation script runs a compiler. If you see `tools-required`, run `xcode-select --install` in Terminal, complete the [Command Line Tools installation](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools), then retry. You do not need a Developer ID certificate or Rust.

Vault reuses the helper in `~/Library/Caches/ai.agent-connector.vault.auth` across hosts. Source, settings or architecture changes select a fresh build. Vault checks the local signature and cached digest before each use. A build or verification failure keeps protected operations unavailable. For `build-failed`, check the toolchain and permissions. If the cache is damaged, close Vault, move only that cache folder aside and run `agent-vault doctor` again. Credentials remain in Keychain.

The local signature provides no publisher identity. Use a trusted source for the package. Published npm releases use [npm provenance](https://docs.npmjs.com/generating-provenance-statements/) to identify the source and build workflow. The locally compiled app is outside that attestation.

## Private input in the host

Run `agent-vault extension omp` or `agent-vault extension pi` to print the absolute extension path. Load that file with the host's `-e` option. The extensions provide only `/vault-add` and `vault_save_local`. Use one extension per host, including any existing family extension. The MCP server remains responsible for sharing and approved actions. Always wait for the masked dialog before typing a key.

## Review a suggested credential

Use **Credentials → Add credential** or ask your agent to open a form. For example, the agent can call `vault_request_save` with the following public details.

```json
{
  "alias": "dev-server",
  "provider": "generic",
  "prefill": { "kind": "ssh-login", "host": "dev.example.test", "port": 22, "username": "demo", "tags": ["dev"] }
}
```

| Kind | Optional suggestions |
| --- | --- |
| `api-key`, `pat`, `token` | `api` with the address and sending method described under [Use an API key with any service](#use-an-api-key-with-any-service) |
| `ssh-login`, `ssh-key` | Host, port, username |
| `account` | HTTP(S) sign-in URL without embedded credentials, query or fragment, and username |
| `database` | Engine, host, port, database name and username |

All types accept `tags`, `scopes` and `expiresOn` (YYYY-MM-DD). Only suggest information the agent already knows and the user considers public. Tool arguments can appear in host history. Leave private connection details blank for local entry. Never put secrets in tool arguments or labels.

With `prefill`, Vault opens a local browser form. Review or correct the suggestions, then enter the secret there. For an SSH key, choose a file or paste a multiline OpenSSH or PEM key and optionally add its passphrase. **Save privately** leaves sharing off. **Manage → View connection** shows the stored connection fields in the unlocked window. Replacing a credential requires entering its secret again.

Login profiles use the `generic` provider. Web accounts and unsupported database engines are storage only. Connection details and secret values live in the OS keystore. The local index stores labels, type and lifecycle metadata. Upgrade clients sharing this data directory before saving the first login profile. Older releases cannot read the new types.

## Use an API key with any service

An API key, personal access token or access token works with any HTTPS service that accepts it in a header, a query parameter or Basic authentication. You decide where each key may go.

1. When adding the key, or later in **Manage → Edit details**, enter the **API address** from the service's documentation, such as `https://api.github.com`. A path such as `https://api.example.com/v1` limits the key to that path. Leave it empty to only store the key.
2. Choose how the service expects the key.

| Send key as | Example | Extra field |
| --- | --- | --- |
| Authorization: Bearer | GitHub, OpenAI and most services | None |
| Custom header | `X-Api-Key: key`, `Authorization: Token key` | Header name and optional text before the key |
| Query parameter | `?api_key=key` | Parameter name |
| Basic authentication | Username with an API token, or the key as the username | Optional username |

3. After the alias is shared, the agent sees the API address and calls `vault_request_api`, for example with `{"itemId":"…","method":"GET","url":"https://api.github.com/user/repos?per_page=5"}`. It can add `headers` and a text `body` of up to 16 KB.
4. Review the exact method, URL, headers and body in **Approvals** and choose **Allow once**. The agent then calls `vault_run_action` with the `requestId`. It receives the status and up to 64 KB of reply text.

For a **GET** request, the arrow beside **Allow once** opens **Allow GET for this session**. Later GET requests from the same session with the same key and API address then run without a review. Other methods, keys, addresses and database checks still ask each time. The choice appears only when the alias is shared for the session. It ends when Vault locks, the session ends, the alias is revoked, the key, its details or its address change, or you choose **Manage → Stop**. You see these requests afterwards in **Activity**, marked as session allowance, not before they run. Some services change data on GET, so review their documentation first.

Vault adds the key itself and only sends it to the approved HTTPS origin and path. It never follows redirects. Requests cannot replace the authentication, host or cookies. If a reply repeats the key, Vault removes it, including common encodings. A service could still transform a key in ways Vault cannot recognize, so only approve addresses you trust. Changing the address or sending method cancels approvals that are waiting.

An agent can suggest an address with `prefill.api` in `vault_request_save`, for example `{"kind":"pat","api":{"url":"https://api.github.com","auth":"bearer"}}`. Check it against the official documentation before you save. Terminal entry stores the key without an address. Add one in **Edit details**.

Request signing (such as AWS Signature V4), OAuth token exchange, client certificates, keys inside the URL path, plain HTTP, file uploads and streaming connections are not supported. Each request has 45 seconds to finish.

## Approve an SSH or database check

1. Ask for a saved alias with `vault_request_share`. Review the alias and caller locally. Get the approved `itemId` using `vault_request_status`.
2. The agent calls `vault_request_access`, for example with `{"itemId":"…","action":"db-count","table":"invoices"}`. Review the saved host, port, user, database and exact command or SQL in **Approvals**. Deny unexpected requests.
3. After the status is approved, call `vault_run_action` with only the new `requestId`. The Vault connects directly to the saved target. Each attempt consumes the approval. A session grant still requires review for each check.

| Action | Extra fields | Result |
| --- | --- | --- |
| `ssh-disk` | None | Total, used and available KiB on / |
| `ssh-service` | `service` without the .service suffix | One systemd service state |
| `db-check` | None | Connection verified with SELECT 1 |
| `db-count` | `table` | Row count |
| `db-nulls` | `table`, `column` | Number of NULL values |

Use a restricted SSH account or a database user with SELECT access only. Check the server's SHA256 host fingerprint with its administrator and enter it locally when saving or approving SSH access. The agent cannot supply the fingerprint, target, shell command or SQL. It receives only the listed result, never raw output or rows.

PostgreSQL, MySQL and MariaDB require verified TLS. For remote MySQL and MariaDB, use a DNS name matching the certificate. Only literal loopback addresses (127.0.0.1 or ::1) offer a per-request option to allow plaintext. When TLS is missing or the certificate cannot be verified, the check stops before the password is sent. **Activity** and the agent then see the reason and the next step. Use simple unqualified table and column names. Use public names only, as tool inputs can appear in chat history.

## Set up an authenticator

Update all Vault clients that share this data directory before adding an account. Older clients may reject the new index. Keep recovery codes from your service separately. Device verification is required. The Mac flow has been tested on hardware. Windows 11 hardware verification is pending. Linux cannot enroll or display codes.

1. In the service's security settings, start setting up an authenticator app. In Vault, choose **Authenticator → Add account**. Choose a public alias. Enter the Base32 setup key in the masked field or import a TOTP QR image. QR decoding runs locally. Protect the original file. Vault does not import from Apple Passwords.
2. Save the account, choose **Show code** and check the account alias before confirming. The first display in the tab you just unlocked can use that device check for 60 seconds. Hiding or reloading the tab clears this option. Otherwise choose **Verify and show** and confirm on your device. Enter the rotating code directly in the service to complete setup. Keep your existing sign-in method until the service confirms enrollment.
3. Ask the agent to request the account alias. Review the session and account in **Approvals**. Only proceed for a sign-in you started. The agent receives a status. You enter the code yourself.

The default is six digits every 30 seconds. Supported TOTP URIs can specify six or eight digits, SHA-1, SHA-256 or SHA-512 and a period of 15–120 seconds. The display closes after at most 90 seconds, on tab hide or when Vault locks. The next display requires a new device check. Displaying a code never extends your unlock period.

## What an agent receives

Saving never grants visibility. To request a specific entry, call `vault_request_share` with `{"alias":"work-search"}`. The host cannot choose the duration. The initial result is the same for an unknown or private alias. Unlock locally if needed, then check the alias and session.

- **Allow once** returns the alias, service, any API address and a temporary `itemId` on the first approved `vault_request_status` check. The alias stays out of `vault_search`. For a supported service, this handle permits one follow-up request within the original five-minute window. A separate review is still required to run an action or show a code.
- **Allow for this session**, behind the arrow beside **Allow once**, makes only that alias discoverable until the session ends, Vault locks or you revoke it in **Manage**. A session is a running MCP server process and may span multiple chats.
- **Deny request** returns a denied status. Closing the dialog with **×** or Escape leaves the request pending until it expires.

While a request waits, `vault_request_status` returns `waitingFor` (`unlock`, `review` or `private-input`), `expiresAt` and `expiresInSeconds`, so the agent can decide whether to wait or do other work. The local window counts down to the same time. `locksInSeconds` appears when the automatic lock comes first, because locking withdraws requests. A finished request reports `denied`, `expired`, `locked` (locking Vault withdrew it), `failed`, `used`, `saved` or `shown`.

The nine tools cannot retrieve a key, read a verification code or unlock the device. The optional `agent-vault tui` handles private input in a dedicated terminal. Only use trusted host extensions for in-host entry.

Items without an API address cannot authorize network requests. Brave Search has a built-in action with a fixed address. Vault sends a search and its credential to the fixed Brave Search endpoint after approval. The host receives result titles and links. Approvals expire five minutes after request creation. Failed attempts also consume approval. Do not include secrets in aliases, tags or queries.

When `agent-vault doctor` reports `tlsVerification: false`, restore certificate verification in the host environment and restart its MCP server. Vault declines API and Brave Search requests while Node's TLS certificate checks are disabled. Local storage remains available.

## Review what was done

**Activity** records each decision and result with the work it covered, such as `GET api.github.com/user/repos?… · HTTP 200`, `Database · Count rows in invoices` or `Web search · api.search.brave.com · 5 results`. It leaves out keys, query values, search words, headers, request bodies, replies, saved servers and usernames. Long URL segments that look like tokens are shortened to `…`. Events saved by older versions have no description. Vault keeps the latest 500 events on this computer.

## Local access and lifecycle

On macOS and supported Windows 11 desktops, unlock each process locally. The default five-minute window does not extend with polling. Choose 1, 5, 15, 30 or 60 minutes. If an agent request is waiting, the locked screen shows how long it has left, without its content or alias. That is separate from the automatic lock. Use `agent-vault lock` to invalidate sessions sharing this data path on their next check. The operating system chooses available verification methods. Linux requires Secret Service and secret-tool and has no additional Vault device lock in this version.

This is an application lock. The trusted boundary includes the OS account, local programs with access to its keystore, and any extension used for input. Older family versions do not enforce the lock. Update every host before relying on it. A headless host needs a trusted local UI for approval.

The default metadata directory is `~/.agent-connector/vault`. The family CLI and standalone package use the same OS user, service namespace and data root. Keep any `AGENT_CONNECTOR_DATA_DIR` override identical. Keys stay in the native keystore. Aliases, grants and activity are local metadata. There is no cross-device sync or key recovery from this index alone.

To remove the software, remove its MCP registrations and run `npm uninstall -g @ken-jo/agent-vault`. This leaves local data in place for other clients. To erase an entry, delete it in Vault before uninstalling. Revoke credentials with their issuer when retiring them.
