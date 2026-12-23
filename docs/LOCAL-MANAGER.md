# Manage agents on this computer

Use **Harness Manager** to inspect installed tools and usage. Use **Agent Vault**
to enter keys privately and approve a search from an agent. Both run locally
and work without an SDK project. You can use either on its own.

## Standalone Vault release candidate

The [independent package](../packages/agent-vault/README.md) includes its own CLI, MCP server and optional OMP and Pi input extensions. It uses the same local Vault as the family commands. Install one MCP registration per host. The commands in this section apply to the release candidate. The older family archive below predates device locking.

Run `agent-vault doctor` to check the environment, `agent-vault` to manage keys, or `agent-vault config` to print a registration. On macOS and supported Windows 11 desktops, unlock the requesting window to share an alias or approve an action. The initial unlock lasts five minutes. `agent-vault lock` invalidates all current sessions sharing this data path at their next check.

Both packages include the same Objective-C authentication source. On macOS,
the first device check or `doctor` builds and locally signs the app in your
user cache. Follow the [Mac setup guide](../packages/agent-vault/README.md#mac-setup)
if Apple Command Line Tools are missing. Windows continues to use Windows Hello.

## Start with npm

With Node.js and npm installed, choose one command and run it in your own terminal.

```sh
npx https://github.com/ken-jo/agent-connector/releases/download/v0.9.0/ken-jo-agent-connector-0.9.0.tgz manager
npx https://github.com/ken-jo/agent-connector/releases/download/v0.9.0/ken-jo-agent-connector-0.9.0.tgz vault
```

Keep the terminal open while using the local app. Stop it with Ctrl+C.
The examples below use a source checkout. For the same CLI commands with npm,
replace `node dist/cli.js` with `npx https://github.com/ken-jo/agent-connector/releases/download/v0.9.0/ken-jo-agent-connector-0.9.0.tgz`.

## Start from source

These commands are in this source tree. Build the checkout before configuring an
agent to run it. Use a Node.js version supported by the repository.

```sh
npm ci
npm run build
node dist/cli.js manager
```

Leave the process running while you use its browser tab. Press Ctrl+C in the
terminal to stop it. A new launch creates a new local session. For a standalone
Vault, run `node dist/cli.js vault` instead. Both commands accept `--no-open`
to print a private link for a browser on the same computer. The link works once,
within five minutes. You can reload the page. If a second page opens the link,
that session ends and pending Vault requests and approvals are withdrawn. Run
the command again for a new link. Keep the link out of chat, screenshots and
shared logs.

## Navigate the local apps

Choose **Scan this computer** to inspect settings. On **MCP Servers**, select a
server name to compare its registration across hosts and scopes. Return to the
list to reuse your filters, or choose **Reset**. Changing scope clears filters
and requires a new scan. **Settings** lists the 29 featured hosts individually
and offers a single exclusion for other integrations. Exclusions apply to this
Manager session only.

Open **Agent Vault** in the same tab. The appearance toggle follows you between
the two views. On a small screen, open the navigation menu to switch views.
In **Credentials**, choose **Private** or **Discoverable** to filter the list. Search
by alias or service and sort by update time, alias or service. **Manage → View
activity** shows only events for that entry. Reset the filter to return to all
events. Clearing activity applies to the entire local history.

A Vault opened from Manager or the standalone CLI has no requesting agent.
Use the window opened by the agent for that session’s **Approvals**. Check the
session, service and remaining time. **Cancel** closes the dialog without
deciding. **Deny request** declines it. A private save does not share the alias.

## Authenticator and agent sign-in requests

Use a build with Authenticator support in every host sharing this Vault before
adding accounts. Follow the [setup steps](../packages/agent-vault/README.md#set-up-an-authenticator)
to enroll a TOTP account. A six-digit code cannot be used as a setup key.

Ask the host to call `vault_request_share` for the account alias. Approve once
or for the current session. The host can send the `itemId` returned by
`vault_request_status` to `vault_request_authentication`.
Review the account and session before allowing or denying the request. The first display within 60 seconds in the tab you unlocked can use that device verification. Other displays require a new check.
After approval, type the code directly into the service. The host can use
`vault_request_status` with the request ID. The `shown` state records a local
display and says nothing about whether the service accepted the sign-in.
The setup key and the rotating codes stay out of MCP responses and activity.

## Private terminal input

Run `node dist/cli.js vault tui` once in a separate terminal and leave it open.
Ask any connected local Vault MCP host to save a key for a public alias such
as `work-api`. Check the displayed alias and service. Only enter the value
when you see the hidden API key prompt. Enter saves, Ctrl+C cancels, and
Ctrl+C while idle stops the receiver. A second concurrent request gets
`busy`. The receiver and MCP must share the same OS account and data root.
Do not run this in an agent-controlled shell or a recorded terminal.
See [SDK integration and host coverage](PRIVATE-INPUT.md).

From your own interactive terminal, run `node dist/cli.js vault add work-api`.
The key prompt hides input. Use Ctrl+C to cancel. Append `brave-search` after
the alias for a Brave key. Only the public alias and service belong in the
command. Do not paste a key into a shell command, agent chat or tool arguments.

For Oh My Pi 19.6.0, load the extension from this built checkout with
`omp -e ./connectors/omp-vault.mjs` or register it once by exporting its
default from an extension file in `~/.omp/agent/extensions/`. Use only one
loading method. Restart OMP and run `/vault-add work-api` in its TUI.
Wait for the masked Agent Vault dialog before typing. Enter saves and Esc
cancels. Interactive agents can call `vault_save_local` for the same dialog
and receive the final status. This requires trusting OMP and its loaded
extensions with local input. Use the standalone terminal if you prefer to
keep that input outside the host process.

These entry paths keep the new credential private. Use `vault_open` for
management and revocation. The MCP tool `vault_request_save`
prefers a running receiver for supported public labels, then uses a local browser if no receiver is available.
An optional `prefill` object opens an editable local browser form directly.
Use the [credential field guide](../packages/agent-vault/README.md#review-a-suggested-credential)
for SSH passwords or private keys, web accounts and databases. Only suggest
public details. Enter passwords, keys and passphrases in the local form.
SSH and supported databases also offer [one-time checks](../packages/agent-vault/README.md#approve-an-ssh-or-database-check). Web accounts are storage only.

### Reuse a key across hosts

On one computer, OMP, Claude Code and Codex can use the same Vault under the
same OS account and data directory (default `~/.agent-connector`). If you set
`AGENT_CONNECTOR_DATA_DIR`, use the same directory for each host. After a
private save in OMP, connect Agent Vault MCP in the other host. Ask it to call
`vault_request_share` with the exact alias. Choose **Allow once**, **Allow for this session**
or **Deny request** in the local window. Only session grants appear in `vault_search`.
They end on lock, revocation or MCP process exit. A process can span multiple chats.
API keys can call the HTTPS address you set for them, one reviewed request per
approval. You can also allow GET requests for the session. See [Use an API key with any service](../packages/agent-vault/README.md#use-an-api-key-with-any-service).
Brave Search entries can run one reviewed query per approval. Entries without an
address are storage only. No entry supplies model login credentials.

### Track expiry and permissions

In **Manage → Edit details**, choose a key type, tags, permission scopes and
an optional expiry date. These local labels are searchable in the dashboard.
They stay out of agent search results. Scopes are notes and do not configure
permissions at the provider. Vault blocks actions from midnight UTC on the
selected date. Change the date when replacing an expired key. Editing details
invalidates outstanding approvals. Use **View activity** to review changes.
Vault retains the latest 500 events locally unless you clear them.

## Harness Manager

1. In **Settings**, choose any hosts to exclude. The default scope is your OS
   user. Add one absolute project folder if you also want to inspect its
   registrations. You can set it at launch with
   `node dist/cli.js manager --project /absolute/path/to/project`.
2. Choose **Scan this computer**. Open **Agents** to inspect one host or
   **MCP Servers** to compare registrations. Check the scope before interpreting
   a difference. A shared name can refer to different tools.
3. Check **Skills**, **Hooks** and **Health** for manual imports, missing files,
   unreadable settings and other items to review. An exported skill may still
   need to be imported into the host. A registration alone cannot establish
   whether a tool runs. Resolve issues in the host or package installer and refresh.
4. In **Usage** or **Leaderboard**, choose a time period and host to inspect
   conversation totals. The project folder above scopes inventory only. Usage
   comes from local logs or available caches across projects. Session and project
   labels are pseudonyms. Some hosts estimate counts or provide no cost.
   Missing cache data and zero usage are different states.

On **MCP Servers**, choose **Enable** or **Disable** and check the host,
scope, file and proposed state. **Apply change** writes that one setting and
rescans. Reload the host to pick up the change. This supports explicit Codex
TOML tables, Kiro, Cline, OpenCode and Kilo Code JSON/JSONC entries and Goose
YAML entries with a boolean enabled flag. Other registrations are view only.
If the file changes, refresh before trying again. Manager MCP stays read-only.

Harness Manager inspects settings without starting the listed MCP servers. Host adapters
vary in what they can read. Its dashboard filters last for this process. A
separately launched MCP server has its own scope.

## Connect a local agent

Choose the stdio server you want. You can add either server with the built-in
installer or configure it manually. Use just one method per host.

### Install from this checkout

For example, register Vault in Cursor for the current OS user. Run from the
repository root after building. Review the dry run before installing.

```sh
node dist/cli.js install --connector ./connectors/agent-vault.mjs --targets cursor --scope user --dry-run
node dist/cli.js install --connector ./connectors/agent-vault.mjs --targets cursor --scope user
```

For read-only Manager tools, use this separate connector.

```sh
node dist/cli.js install --connector ./connectors/agent-manager.mjs --targets cursor --scope user
```

Restart Cursor after installation. Both entries point to the built checkout, so
keep it in place. If you move it, repeat the installation from the new location.
To remove an installed server, run its corresponding command and restart the host.

```sh
node dist/cli.js uninstall --connector-id agent-vault --targets cursor --scope user
node dist/cli.js uninstall --connector-id agent-manager --targets cursor --scope user
```

### Configure manually

The examples below use the `mcpServers` convention.
Replace the script path with the absolute path to your built checkout. Use an
absolute Node executable path if your desktop app cannot find `node`. Merge only
the desired entry into the host's existing settings, preserving other entries.
Hosts with a different settings format need the same command and arguments in
their native format.

### Read-only Manager tools

```json
{
  "mcpServers": {
    "agent-manager": {
      "command": "node",
      "args": ["/absolute/path/to/agent-connector/dist/cli.js", "manager-mcp"]
    }
  }
}
```

Optionally append `"--project", "/absolute/path/to/project"` to the argument list.
Restart the host, then ask which hosts register a particular server. The tools are
`manager_hosts`, `manager_servers`, `manager_skills`, `manager_hooks`,
`manager_health` and `manager_usage`. The last tool reports aggregate host
totals. The host and its model can see tool results, including inventory labels.
This server has no Vault tools.

## Agent Vault

```json
{
  "mcpServers": {
    "agent-vault": {
      "command": "node",
      "args": ["/absolute/path/to/agent-connector/dist/cli.js", "vault-mcp"]
    }
  }
}
```

Restart the host. A local desktop browser is required for alias sharing and search approvals. Each running Vault MCP process has a separate approval inbox. Use the
window that process opens to approve a request or share a label. A standalone
Vault window can manage the same stored keys but has no current MCP caller.

1. **Save.** Ask the agent to open a private entry window for an alias such as
   “Work search”. `vault_request_save` takes the alias, service and optional suggestions. Enter the
   value only in the private terminal or local masked field. The agent can check
   `vault_request_status`. Saving does not test the key with the service.
2. **Review an alias request.** After `vault_request_share`, the first approved
   `vault_request_status` response returns an alias, service and `itemId`.
   A one-time ID allows one supported follow-up request before the original
   five-minute deadline. Another MCP session needs its own grant.
3. **Approve a search.** For a Brave Search entry, `vault_request_access` opens
   the exact query for review. Approve once or deny. Pending and approved
   requests expire five minutes after creation. `vault_run_action` consumes
   one approval, even on failure. Brave receives the query and authentication
   header. The agent receives result titles and URLs.
4. **Approve an API request.** For any other API key, set its address under
   **Manage → Edit details**. `vault_request_api` then opens the exact method,
   URL, headers and body for review. The key only goes to that address. The agent
   receives the status and reply text with the key removed.
5. **Approve a connection.** With a shared SSH or database profile, review the
   saved destination and exact command or SQL requested via `vault_request_access`.
   Supply a trusted SSH fingerprint locally or require verified database TLS.
   Each approval allows one `vault_run_action` attempt. The agent receives disk
   usage, a service state, connection confirmation or a count.
6. **Review and revoke.** Use **Credentials** to remove a session's visibility,
   replace a value or delete a local entry. Review **Activity** for decisions,
   the work they covered and outcomes. It leaves out keys, query values, bodies
   and replies. Local deletion does not cancel a key at its provider.

Values use macOS Keychain, Linux Secret Service or Windows Credential Manager.
If the native store is unavailable, restore access to it before saving.
Vault keeps alias metadata and activity under the local application data root.
The MCP interface has no key retrieval tool. This boundary covers Vault's own
inputs and outputs. It does not isolate other software with control of the same
OS account.

To disconnect an MCP server, remove just its registration from the host and
restart the host. This leaves the stored keys in place.
