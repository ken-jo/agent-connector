# Agent Vault

Store API keys, tokens, SSH logins, web accounts and database credentials. Your agent runs its own commands with them and never sees the values. Generate verification codes locally. Run the Vault on its own or connect a local MCP host. Harness Manager is optional. This release candidate requires Node.js 22 or newer.

## Try a local build

From the repository root, run `npm ci`, `npm run build:vault` and `npm pack --workspace @ken-jo/agent-vault --ignore-scripts`. Install the resulting archive with `npm install -g ./ken-jo-agent-vault-0.1.0-rc.6.tgz`. The same archive works across platforms.

1. Run `agent-vault doctor` to check the native store and device verification without requesting authentication.
2. Run `agent-vault` to open the local UI. Its private link works once, for five minutes. Reloading the page is fine. If the same link is opened in a second page, at any time, Vault ends that session and withdraws pending requests and approvals. Run the command again for a new link. Keep the link out of chat, logs and screenshots. Use `agent-vault add work-api` to create a storage-only entry in an interactive terminal. Enter the value only in the masked input.
3. Run `agent-vault config` to print a local registration using absolute paths for hosts with an `mcpServers` object. For other hosts, configure the stdio command `agent-vault-mcp` or `agent-vault mcp`. Register one server per host. Restart the host after updating.
4. Ask the agent for work that needs the key, such as a database query. It finds the alias, writes the command and runs it with `agent-vault run`. Vault asks you the first time that session uses the key. Close the host to end its session.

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

Run `agent-vault extension omp` or `agent-vault extension pi` to print the absolute extension path. Load that file with the host's `-e` option. The extensions provide only `/vault-add` and `vault_save_local`. Use one extension per host, including any existing family extension. The MCP server remains responsible for permissions and approved requests. Always wait for the masked dialog before typing a key.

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

All types accept `tags`, `scopes`, `expiresOn` (YYYY-MM-DD) and `programs`, the only [programs that may use it](#limit-a-credential-to-programs). Only suggest information the agent already knows and the user considers public. Tool arguments can appear in host history. Leave private connection details blank for local entry. Never put secrets in tool arguments or labels.

With `prefill`, Vault opens a local browser form. Review or correct the suggestions, then enter the secret there. For an SSH key, choose a file or paste a multiline OpenSSH or PEM key and optionally add its passphrase. Saving a requested credential also lets that session use it until Vault locks. **Manage → View connection** shows the stored connection fields in the unlocked window. Replacing a credential requires entering its secret again.

Login profiles use the `generic` provider. Connection details and secret values live in the OS keystore. The local index stores labels, type and lifecycle metadata. Upgrade clients sharing this data directory before saving the first login profile. Older releases cannot read the new types.

## Run commands with a credential

Vault does not define or judge commands. The agent writes the same command it would write without Vault and leaves only the key to Vault.

```sh
agent-vault run --session session-… --env PGPASSWORD=shop-db -- psql -h db.example.test -U reader shop -c "select count(*) from orders"
agent-vault run --session session-… --env NODE_AUTH_TOKEN=npm -- npm publish
```

Keep `.env` files as they are, without the password. An agent looks for a saved credential with `vault_search` when a normal command fails because a key is missing. Tools that are already signed in, such as `gh`, need no Vault. Each search result has a `run` prefix that names the session and starts this installation, also when `agent-vault` is not on `PATH`. The agent replaces `NAME` with the variable its program reads. Repeat `--env` for several credentials, up to 12.

For login types, `run` passes the password. For an SSH private key it passes the key text, so the command must load it, for example into `ssh-agent`. The agent finds the host and username in your project, not in Vault.

### What Vault asks

| When | What you decide |
| --- | --- |
| Vault is locked | Unlock on your device |
| The credential is missing | Enter and save it |
| A session uses a credential for the first time | See the program and first command, then allow or deny |
| The program is not on the credential's list | Edit the list, or deny |

Later commands do not ask again. **Allow until Vault locks** is the default. Behind the arrow, **Allow for this session** keeps only that credential open after the automatic lock. All others stay locked. It ends when the session ends, you choose **Lock all** or **Manage → Revoke**, or the credential changes. A session is a running MCP server process and may span multiple chats. Linux has no device lock in this version, so there the permission lasts for the session.

### Limit a credential to programs

**Only for program** is optional. Enter names such as `psql, pg_dump`, without paths or arguments. Leave it empty to allow any program. When another program tries, Vault refuses and tells the agent to call `vault_request_program`. That opens the list with the program added. Nothing changes until you save. A name follows the file you saw on the first use. Another file with the same name asks again.

An allowed program receives the credential in its environment and can do anything with it. Vault checks which program starts, not what it does. Programs such as `node`, `python` or `sh` run any script, so allowing them allows much more than one tool. Vault hides the value where it appears unchanged in the command's output. It cannot recognize an encoded value or one written to a file. Give credentials the least access they need, such as a read-only database user.

### Command details

- The command starts directly, without a shell. For pipes or variables, use `sh -c '…'`. A pipe outside the command, such as `agent-vault run … -- psql … | head`, works as usual.
- Standard input is passed on. Output goes through Vault, so programs see no terminal and may leave out colors or progress bars.
- The exit code is the command's own. Vault uses 127 when the program is not found, 126 when it cannot start and 1 when access is refused.
- `agent-vault run` waits up to five minutes for your answer. If the host stops it earlier, the request stays open and the next try uses your answer.
- The host's MCP server and its terminal need the same `AGENT_CONNECTOR_DATA_DIR` and OS user. A sandbox that blocks `127.0.0.1` or the data folder also blocks `run`.

### Browser tabs

Each session uses one Vault tab. A request appears in the tab you have in view. If it is hidden, a new tab opens in front and the old one closes. A tab opened for a request closes after you answer, unless you start using it. A tab also closes when its session ends. If a browser does not let pages close themselves, the tab says that it ended.

## Use an API key with any service

`run` works for command line tools. This section is for calls that Vault sends itself, so that the key never reaches a program.

An API key, personal access token or access token works with any HTTPS service that accepts it in a header, a query parameter or Basic authentication. You decide where each key may go.

1. When adding the key, or later in **Manage → Edit details**, enter the **API address** from the service's documentation, such as `https://api.github.com`. A path such as `https://api.example.com/v1` limits the key to that path. Leave it empty to only store the key.
2. Choose how the service expects the key.

| Send key as | Example | Extra field |
| --- | --- | --- |
| Authorization: Bearer | GitHub, OpenAI and most services | None |
| Custom header | `X-Api-Key: key`, `Authorization: Token key` | Header name and optional text before the key |
| Query parameter | `?api_key=key` | Parameter name |
| Basic authentication | Username with an API token, or the key as the username | Optional username |

3. The agent sees the API address and calls `vault_request_api`, for example with `{"itemId":"…","method":"GET","url":"https://api.github.com/user/repos?per_page=5"}`. It can add `headers` and a text `body` of up to 16 KB.
4. Review the exact method, URL, headers and body in **Approvals** and choose **Allow once**. The agent then calls `vault_run_action` with the `requestId`. It receives the status and up to 64 KB of reply text.

For a **GET** request, the arrow beside **Allow once** opens **Allow GET for this session**. Later GET requests from the same session with the same key and API address then run without a review. Other methods, keys and addresses still ask each time. It ends when Vault locks, the session ends, the key, its details or its address change, or you choose **Manage → Stop**. You see these requests afterwards in **Activity**, marked as session allowance, not before they run. Some services change data on GET, so review their documentation first.

Vault adds the key itself and only sends it to the approved HTTPS origin and path. It never follows redirects. Requests cannot replace the authentication, host or cookies. If a reply repeats the key, Vault removes it, including common encodings. A service could still transform a key in ways Vault cannot recognize, so only approve addresses you trust. Changing the address or sending method cancels approvals that are waiting.

An agent can suggest an address with `prefill.api` in `vault_request_save`, for example `{"kind":"pat","api":{"url":"https://api.github.com","auth":"bearer"}}`. Check it against the official documentation before you save. Terminal entry stores the key without an address. Add one in **Edit details**.

Request signing (such as AWS Signature V4), OAuth token exchange, client certificates, keys inside the URL path, plain HTTP, file uploads and streaming connections are not supported. Each request has 45 seconds to finish.

## Set up an authenticator

Update all Vault clients that share this data directory before adding an account. Older clients may reject the new index. Keep recovery codes from your service separately. Device verification is required. The Mac flow has been tested on hardware. Windows 11 hardware verification is pending. Linux cannot enroll or display codes.

1. In the service's security settings, start setting up an authenticator app. In Vault, choose **Authenticator → Add account**. Choose a public alias. Enter the Base32 setup key in the masked field or import a TOTP QR image. QR decoding runs locally. Protect the original file. Vault does not import from Apple Passwords.
2. Save the account, choose **Show code** and check the account alias before confirming. The first display in the tab you just unlocked can use that device check for 60 seconds. Hiding or reloading the tab clears this option. Otherwise choose **Verify and show** and confirm on your device. Enter the rotating code directly in the service to complete setup. Keep your existing sign-in method until the service confirms enrollment.
3. Ask the agent to request the account alias. Review the session and account in **Approvals**. Only proceed for a sign-in you started. The agent receives a status. You enter the code yourself.

The default is six digits every 30 seconds. Supported TOTP URIs can specify six or eight digits, SHA-1, SHA-256 or SHA-512 and a period of 15–120 seconds. The display closes after at most 90 seconds, on tab hide or when Vault locks. The next display requires a new device check. Displaying a code never extends your unlock period.

## What an agent receives

Any session on this computer that is connected to an unlocked Vault can find aliases, services, API addresses and allowed programs. It cannot see tags, scopes, usernames, hosts or values. Finding an alias does not allow its use. Do not put private information in an alias.

**Deny request** returns a denied status. Closing the dialog with **×** or Escape leaves the request pending until it expires.

While a request waits, `vault_request_status` returns `waitingFor` (`unlock`, `review` or `private-input`), `expiresAt` and `expiresInSeconds`, so the agent can decide whether to wait or do other work. The local window counts down to the same time. `locksInSeconds` appears when the automatic lock comes first, because locking withdraws requests. A finished request reports `denied`, `expired`, `locked` (locking Vault withdrew it), `failed`, `used`, `saved` or `shown`.

The nine tools cannot return a key, read a verification code or unlock the device. The optional `agent-vault tui` handles private input in a dedicated terminal. Only use trusted host extensions for in-host entry.

Without an API address, Vault sends no requests with an item. Brave Search has a built-in action with a fixed address. Vault sends a search and its credential to the fixed Brave Search endpoint after approval. The host receives result titles and links. These approvals expire five minutes after request creation. Failed attempts also consume approval. Do not include secrets in aliases, tags or queries.

When `agent-vault doctor` reports `tlsVerification: false`, restore certificate verification in the host environment and restart its MCP server. Vault declines API and Brave Search requests while Node's TLS certificate checks are disabled. Local storage remains available.

## Review what was done

**Activity** records each decision and result with the work it covered, such as `GET api.github.com/user/repos?… · HTTP 200`, `Command · npm publish` or `Web search · api.search.brave.com · 5 results`. For commands it keeps only the program and a plain subcommand. It leaves out arguments, keys, query values, search words, headers, request bodies, replies, saved servers and usernames. Long URL segments that look like tokens are shortened to `…`. Events saved by older versions have no description. Vault keeps the latest 500 events on this computer.

## Local access and lifecycle

On macOS and supported Windows 11 desktops, unlock each process locally. The default five-minute window does not extend with polling. Choose 1, 5, 15, 30 or 60 minutes. If an agent request is waiting, the locked screen shows how long it has left, without its content or alias. That is separate from the automatic lock. Use `agent-vault lock` to invalidate sessions sharing this data path on their next check. The operating system chooses available verification methods. Linux requires Secret Service and secret-tool and has no additional Vault device lock in this version.

This is an application lock. The trusted boundary includes the OS account, local programs with access to its keystore, and any extension used for input. A program running as you could read the private session file that `agent-vault run` uses, or the keystore itself. Older family versions do not enforce the lock. Update every host before relying on it. A headless host needs a trusted local UI for approval.

The default metadata directory is `~/.agent-connector/vault`. The family CLI and standalone package use the same OS user, service namespace and data root. Keep any `AGENT_CONNECTOR_DATA_DIR` override identical. Keys stay in the native keystore. Aliases, grants and activity are local metadata. There is no cross-device sync or key recovery from this index alone.

To remove the software, remove its MCP registrations and run `npm uninstall -g @ken-jo/agent-vault`. This leaves local data in place for other clients. To erase an entry, delete it in Vault before uninstalling. Revoke credentials with their issuer when retiring them.
