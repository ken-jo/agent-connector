# Changelog

## Unreleased

### Added

- Agents can run their own commands with saved credentials: `agent-vault run --env PGPASSWORD=shop-db -- psql …`. Vault puts the value in that one process and hides it in the output. It asks once when a session first uses a credential, not for each command. You can keep a single credential open for the session after the automatic lock.
- A credential can be limited to programs such as `psql`. An agent can ask you to extend the list with `vault_request_program`.
- Agent Vault can use an API key with any HTTPS service. Set the key's API address and how the service expects it (Bearer, custom header, query parameter or Basic authentication). The new `vault_request_api` tool proposes one request under that address. You review the exact method, URL, headers and body, and Vault adds the key itself. Previously only Brave Search keys could be used.
- You can allow an API key's GET requests for the current session instead of one at a time. Writes still need a review each. Activity marks requests that ran under the allowance.
- On Windows, the Windows Hello prompt takes focus after you choose Unlock, so you can use it without clicking it first.
- The locked Vault screen shows when a waiting agent request expires, without revealing the request. `vault_request_status` tells the agent what a request waits for and how long is left, and separates denied, expired and locked requests.
- Vault activity records what each approval, denial and result covered, such as `GET api.github.com/user/repos?… · HTTP 200`. Keys, query values, bodies and replies are left out.

### Changed

- Agent Vault is now developed in its own repository. The `vault` and `vault-mcp` commands, saved keys and settings stay the same, and Agent Connector still includes Vault with nothing extra to install.
- Agent Vault keeps one browser tab per session. Requests appear in the tab in view, a hidden tab is replaced, and tabs close when their request or session ends. Before, each request opened another tab.
- Agents can find the alias of every saved credential. Using one still needs your permission. The Private and Discoverable setting and `vault_request_share` are gone.
- Install names each environment variable that ends up as plain text in a host config, and creates such a config readable only by the user. Existing files keep their mode.

### Removed

- The fixed SSH and database checks in `vault_request_access`. Use `agent-vault run` with the usual command line tools. Saved SSH and database credentials keep working.

### Fixed

- Installing or uninstalling a connector keeps the comments, order and layout of the host's JSON, TOML and YAML config. Only the connector's own entries change. A TOML or YAML config that cannot be parsed is now reported and left untouched instead of being replaced.
- A connector installed with `npx <package> install` keeps working after npm clears its cache. The package and its dependencies are copied to `~/.agent-connector/packages`, and `uninstall --purge` removes the copies with the last connector.
- Connectors installed at the same time no longer overwrite each other's entries. Commands that change host configs take turns, and each JSON, TOML or YAML config is replaced in one step.
- Installing a connector built on an older agent-connector no longer downgrades the launcher that all connectors share.
- `npm:` and archive sources install when the temp directory and the data directory are on different file systems.

## 0.9.0 — 2026-12-14

### Added

- Harness Manager compares local MCP registrations, skills, hooks and usage across hosts. The local dashboard previews changes to supported MCP server switches. Its read-only MCP server lets an agent inspect workspace summaries.
- Agent Vault accepts private key input through a local window or terminal and stores values in the OS credential store. Users can set expiry dates, tag entries, record scopes, rotate keys, review activity, share aliases per session and approve individual Brave Search requests.
- The SDK supports approval, selection, confirmation and private input with host-specific capabilities. The [interaction guide](docs/INTERACTIONS.md) documents available surfaces and verification limits.

### Changed

- The website separates user workflows from developer guides and highlights 29 hosts. Manager and Vault use the same navigation and visual language.
- Updated host adapters and installation checks, including desktop and IDE integrations. Devin Desktop retains the Windsurf configuration identifier.

## 0.8.0 — 2026-09-11

A connector can now declare the OAuth 2.0 providers its server talks to: the
user logs in once in the browser, the refresh token lives in the OS keystore,
and the server mints access tokens from the SDK. Three ways to supply the OAuth
app (the framework ships no client ids), a runnable three-login sample with a
token exchange service, and a per-provider app registration hub in the Operate
guide.

### Highlights — logins that live in the keystore

An MCP server that reads Google Search Console, Bing Webmaster Tools or
PostHog needs a user's authorization, and every connector author has been
building the same browser flow, the same token refresh and the same "where do
I keep the refresh token" decision alone. 0.8.0 makes that the framework's job.

**One block for the author.** Declare the provider next to the server:

```js
oauth: {
  google: {
    provider: "google",
    clientId: "1234-abcd.apps.googleusercontent.com",
    clientSecret: "${secret:google-client-secret}",
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  },
}
```

**One login for the user.** `acme-seo auth login google` opens the browser and
runs the authorization-code flow with PKCE S256 against a listener on
`127.0.0.1` that accepts exactly one request; with no browser to open, the
device-code prompt (`Visit <verification_uri> and enter code <user_code>`)
where the preset supports it. The refresh token is stored in the connector's
keystore namespace as `oauth.<key>.refresh-token` — the same store
`secrets set` writes to — and the CLI confirms with
`logged in to "google" (Google) for connector acme-seo — refresh token stored in keychain`.

**One call for the server.** `getAccessToken({ connectorId, key })` from
`@ken-jo/agent-connector/sdk` refreshes, caches the token in process memory
until 60 s before expiry and stores a rotated refresh token. With no stored
login it runs the login itself when a browser can be opened and otherwise
fails closed with the exact `auth login` command (`OAuthLoginRequiredError`),
so a connector installed as a host plugin still logs in on its first tool call.

**Nothing leaks.** Access tokens live only in process memory and on
`auth token <key>`'s stdout; nothing else ever prints a token, an authorization
code, a PKCE verifier or a client secret, and host configs, package manifests
and the metadata file `~/.agent-connector/oauth/<id>.json` (mode 0600) never
carry one. Endpoints must be https (http on a loopback host only, for tests),
may not carry credentials or a fragment, and a token request never follows a
redirect.

**Who supplies the app — three ways.** agent-connector ships no client ids.
Developer-provided: a literal `clientId` with no secret (a public client), a
literal `clientSecret` only for `google` (Google documents an installed app's
client secret as not confidential), or `tokenExchangeUrl` — the developer's own
https token exchange service that holds the client secret; the connector sends
`client_id` and never a secret, and the wire contract is in `llms-full.txt`
§2.2. User-registered: `clientId: "${secret:NAME}"` plus
`clientSecret: "${secret:NAME}"` — each user registers their own app and stores
both with `secrets set`, and `install`, `doctor` and `auth login` name the
`secrets set` commands still to run. The project hosts no login relay.

**Day two is covered.** `install` warns per absent login and per referenced
secret that is not set, `doctor` reports `<id>: logins`, `auth status` prints
`key  provider  present  obtained  via` without touching the network, and
`auth logout` revokes at the provider when the preset has a revocation
endpoint before forgetting the token.

### Added

- **OAuth 2.0 logins — `oauth.<key>`** (#344). Presets `google`, `microsoft`
  (tenant option), `github`, `bing-webmaster`, `posthog` (region option; the
  client id is the https URL of a Client ID Metadata Document) and `generic`
  (RFC 8414 / OIDC discovery from `issuer`, or explicit endpoints). Flows:
  `loopback` (authorization code + PKCE S256, `redirectPort` for providers
  that match the redirect URI exactly, `redirectPath` default `/callback`) and
  `device` (RFC 8628; `microsoft`, `github` and `generic`), selected by `flow: "auto"`
  from whether a browser can be opened. Refresh, revocation, `state`
  verification (a present `state` is always verified; a missing one is waived
  only for a fixed-`redirectPort` login of a preset whose documented response
  carries none), per-preset extra authorization parameters. `defineConnector`
  validates keys, scopes, ports, paths and endpoint URLs offline with exact
  `ConnectorConfigError` messages; presets are applied by the engine.
- **`auth login | status | logout | token [<key>] [--device|--loopback] [--port <n>] [--json]`**
  (#344). Human text goes to stderr (`Opening <label> authorization in your
  browser…` then the URL, or `Authorize <label> at: <url>` with no browser);
  `status` never fails on a missing login; `logout` reports
  `(revoked at the provider)` or `(nothing was stored)`; `token` prints only the
  access token to stdout and exits 1 with
  `login "<key>" is not present for connector <id> — run auth login <key> --connector-id <id>`
  when there is none. Usage errors (an undeclared key names the declared ones)
  exit 2, engine failures 1 with a `hint:` line when the preset has one. Branded
  CLIs (`createConnectorCli`) auto-scope it to their connector. `install` warns
  `login "<key>" (<provider>) is not present — run auth login <key> before the server needs it`;
  `doctor` adds the framework check `<id>: logins` (pass `<n> login(s) present`,
  warn `not logged in: a, b — run auth login <key>`; no network).
- **SDK** (#344): `getAccessToken`, `login`, `logout`, `loginStatus`,
  `canOpenBrowser`, `OAUTH_PRESET_IDS`, `getOAuthPreset`, `discoverEndpoints`,
  `OAuthError`, `OAuthLoginRequiredError` and the types `OAuthPreset`,
  `TokenSet`, `LoginResult`, `LoginStatus`, `AccessTokenOptions`,
  `OAuthLoginDef`, `ResolvedOAuthLoginDef`, `OAuthPresetId` from
  `@ken-jo/agent-connector/sdk`. Docs: README, `llms-full.txt` (§2.2, `### auth`,
  §9.1), the site CLI reference and Operate guide, the authoring skill reference.
- **Three ways to supply the app** (#347). `tokenExchangeUrl` (https; exclusive
  with `clientSecret`): the authorization-code exchange, every refresh and
  device-code polling go there with `client_id` and never a secret, the device
  authorization request and revocation stay at the provider, and the login
  first says `Tokens are exchanged through <url> (the connector's token exchange service)`.
  `${secret:NAME}` client ids and secrets are read from the keystore at login
  and refresh time; an unset name is a `SecretResolutionError`, `install` warns
  `login "<key>" (<provider>) references secret "<NAME>" which is not set — run secrets set <NAME> before auth login <key>`
  before the absent-login line, `doctor` warns
  `secrets not set for login(s) <key>: <NAME> — run secrets set <name>` with the
  per-name fix, and `auth login` exits 1 naming the command. A literal
  `clientSecret` is refused for every preset but `google`, a literal `clientId`
  or `${env:VAR}` stays allowed, and `clientSecret` with `tokenExchangeUrl` is
  refused as exclusive. Hardening: every token, device and revocation endpoint
  must be https (http on a loopback host only) without credentials or a
  fragment, every token POST uses `redirect: "error"`, and provider-supplied
  text is stripped of control and format characters before it reaches a
  message.
- **`examples/seo-connector`** (#346, #347, #348): a runnable MCP server with
  three logins — Google Search Console (developer-provided literal secret),
  Bing Webmaster Tools (user-registered `${secret:…}` id and secret, with a
  commented `tokenExchangeUrl` alternative) and PostHog (no secret, CIMD client
  id) — five tools, a branded CLI, and `token-exchange-service.mjs`: an
  env-configured service (`TOKEN_EXCHANGE_CLIENT_ID`, `_CLIENT_SECRET`,
  `_TOKEN_ENDPOINT`, `_CLIENT_AUTH` post|basic, `_LISTEN`) that accepts only its
  own `client_id` and the three grant types, refuses a repeated parameter or an
  inbound `client_secret`, forwards only the accepted grant's parameters, never
  follows a provider redirect, returns the provider's response unchanged and
  logs one body-free line per request. The README walks through every
  registration and the tests drive the service end to end against a mock
  provider.
- **Operate guide: per-provider app registration hub** (#346) — for each
  preset, where to register, the redirect URI to enter, the credentials the
  provider hands back, what the developer ships, and the quirks; issue #345
  collects requests for further presets.

### Changed

- **`bing-webmaster` guidance** (#348): Bing's OAuth-client registration form
  refuses a redirect URI with no letters after a dot (`http://127.0.0.1:<port>/callback`
  and `http://localhost:<port>/callback` both fail its check before anything
  reaches Bing's server), so a loopback login sets `redirectPath` to a dotted
  path such as `/callback.html` next to its fixed `redirectPort`. The preset
  comment, the README and `llms-full.txt` preset rows, the Operate guide's Bing
  row and the sample say so; a drift test pins the sample's config against the
  redirect URI its README tells the user to register.

### Verified

- **A live Bing Webmaster Tools login** through `examples/seo-connector`
  completed over the loopback with the keychain backend and `auth status`
  listed it as present (2026-09-11), with the app registered as
  `http://127.0.0.1:48213/callback.html`.
- **Not exercised against a live provider**: `google`, `microsoft`, `github`
  and `posthog` logins, the device-code flow and the token exchange service —
  each runs end to end against the mock provider in the test suite.

## 0.7.0 — 2026-09-10

A connector can now reference secrets the user keeps in the OS keystore instead
of shipping them through host config files; `install` accepts `.zip` sources and
installs a fetched connector's dependencies; two more content surfaces (droid
status line, junie skills); every registered host has a verification lane.

### Highlights — secrets that never touch a host config

Every MCP server needs a credential, and until now every connector author solved
the same problem alone: bake the key into a host's JSON config, ask users to
export environment variables, or write keychain glue for each operating system.
0.7.0 makes that the framework's job.

**One line for the author.** Reference the secret where the env var would be:

```js
server: {
  transport: "stdio",
  command: "npx",
  args: ["-y", "@acme/db-mcp"],
  env: { ACME_API_KEY: "${secret:api-key}" },
}
```

**One command for the user.** `acme-db secrets set api-key` asks for the value
with a hidden prompt (or reads stdin) and stores it in the operating system's
keystore: macOS Keychain, Linux Secret Service, Windows Credential Manager. An
opt-in plaintext file store covers headless machines.

**Nothing in between.** Host config files carry only the serve wrapper's
placeholder (`--secret-env ACME_API_KEY={secret:api-key}`, a form no host
expands). At launch the wrapper reads the keystore and injects the value into
the server process alone; the value never appears in argv, in a host file, in
the names index, in telemetry or in any CLI output. A missing or empty secret
stops the launch with the exact `secrets set` command instead of starting the
server with an empty key, and each connector id is its own keystore namespace.

**Day two is covered.** `install` warns per unset name, `doctor` reports
`<id>: secrets`, `secrets list` and `secrets check` show state without values,
and MCPB bundles and registry `server.json` declare the secrets for hosts that
install the package themselves.

**And it is an SDK, not only a CLI.** `openSecretStore({ connectorId })` gives a
connector's own tooling the same store — `get`, `set`, `delete`, `list`,
`availability`, `selfTest` — with `findSecretRefs`, `resolveSecretBackendId`,
`SECRET_BACKEND_IDS`, `SecretError` and `SecretResolutionError` exported from
the package root:

```ts
import { openSecretStore } from "@ken-jo/agent-connector";

const store = openSecretStore({ connectorId: "acme-db" });
store.set("api-key", value); // the value is never logged or printed
store.has("api-key");        // true
store.list();                // [{ name, backend, present, updatedAt }]
```

### Added

- **OS-keystore secrets — `${secret:NAME}`** (#341). A stdio server writes
  `"${secret:NAME}"` as a value in its `env` (base `server.env` or a
  `platforms[<id>].server.env` override) and the user stores the value once with
  `secrets set NAME`. `defineConnector` moves such entries into the new
  `ServerDef.secretEnv`, rejects the reference in every other server field
  (`command`, `args`, `cwd`, `url`, `headers`, `auth`) and on remote servers
  (an override is judged by the transport it inherits), and leaves a
  reference-free server byte-identical. Hosts see only the `serve` wrapper's
  `--secret-env NAME={secret:NAME}` placeholder; at launch the wrapper reads the
  keystore, expands any `${env:VAR}` around a reference, injects the value into
  the real server's environment only, and refuses to start when a name is unset
  or empty (`SecretResolutionError` with the `secrets set` hint). A server with
  secrets is wrapped even when telemetry is off (measurement disabled, judged by
  the host's effective server); `doctor --probe` resolves the same way. Backends:
  `keychain` (macOS, `/usr/bin/security`, value as hex on stdin), `secret-service`
  (Linux, `secret-tool` over D-Bus, value on stdin, 8192-byte cap),
  `credential-manager` (Windows, PowerShell under `%SystemRoot%` calling
  `CredRead/Write/DeleteW`, value in the child environment, 2560-byte cap) and
  the opt-in plaintext `file` store (`<dataRoot>/secrets/file-store.json`,
  0700/0600). Selection: `--backend`, else `AGENT_CONNECTOR_SECRETS_BACKEND`,
  else the OS-native backend; a names-only index records which backend holds
  each name, and each connector id is its own keystore service.
- **`secrets set | delete | list | check`** (#341): the value comes from a hidden
  TTY prompt or stdin (no `--value` flag) and is never printed; `list` shows
  `name  backend  present  updated`; `check` reports availability and runs a
  write → read → delete self-test; usage errors exit 2, keystore failures 1.
  Branded CLIs (`createConnectorCli`) auto-scope it to their connector.
  `install` warns per unset name (and per unset, defaultless `${env:VAR}`
  inside a secret-bearing value), and when a connector id is re-registered from
  another module while secrets are stored under it; `doctor` adds the framework
  check `<id>: secrets`. MCPB `user_config` gets one sensitive, required field
  per referenced name substituted into the env template; registry `server.json`
  declares the env var as a secret, required `environmentVariables` entry.
- **SDK** (#341): `openSecretStore`, `findSecretRefs`, `resolveSecretBackendId`,
  `SECRET_BACKEND_IDS`, `SecretError`, `SecretResolutionError` and the store
  types are exported from the package root. Docs: README, `llms-full.txt`
  (§2.2, `### secrets`, §9.1), the site CLI reference and Operate guide §6, the
  authoring skill reference.
- **`.zip` connector sources** (#337): `install <path-or-URL>.zip` extracts with
  `unzip` or a zip-capable bsdtar (macOS / Windows), ignores `__MACOSX`, and
  flattens a single top-level directory; a direct `.zip` URL no longer falls
  into the git-clone path. Closes #264.
- **Dependencies of a fetched connector** (#337): when a fetched connector's
  `package.json` declares dependencies its `node_modules` does not satisfy,
  `install` runs `npm install --ignore-scripts --omit=dev` there (via `npm.cmd`
  on Windows) before the package gate loads the config. Refs #250.
- **droid status line** (#338): `statusLine = { command, maxRows? }` in
  `~/.factory/settings.json` (user) or `<projectDir>/.factory/settings.json`
  (project), through the config-patch ownership ledger (set-if-absent, drift is
  warned, first writer wins, removed only when last owner and unchanged). The
  runtime parser maps no host fields — it returns `{ host, capabilities, raw }`
  only. Status line hosts: 3 → 4. Closes #266.
- **junie Agent Skills** (#340): `<projectDir>/.junie/skills/<name>/SKILL.md`
  and `~/.junie/skills/<name>/` with frontmatter `name` / `description` and
  supporting resources. Skills hosts: 35 → 36. Closes #267.

### Changed

- **Package-metadata context across framework copies** (#337): the
  `AsyncLocalStorage` behind `withConnectorPackageMetadata` lives on
  `globalThis` under `Symbol.for("@ken-jo/agent-connector:package-metadata-context")`,
  so a fetched connector importing its own `node_modules/@ken-jo/agent-connector`
  copy still sees the installing copy's metadata. Takes effect once both copies
  carry this release.
- **Shared owned-JSON-leaf helpers** (#338): `BaseAdapter.installOwnedJsonLeaf`
  / `uninstallOwnedJsonLeaf` and `src/core/json-leaf.ts`; qwen-code and
  antigravity-cli delegate to them, behavior unchanged.
- **README** links the Troubleshooting page from the CLI table (#336). Closes #263.

### Verified

- **42 of 42 registered hosts have a `verify-host` lane** (#339): cline
  (placement-only — the CLI has no offline accept verb; `dirs` pre-creates
  `~/.cline` so the CLI settings mirror is exercised) and open-interpreter
  (live-accept at user scope; `acceptScopes` marks the project scope, which the
  CLI does not read, as placement-only). Closes #268.
- **Keystore backends** (#341): the macOS keychain round trip (`security -i`
  write, `-g` read, update, delete, unicode and multi-line values) runs against a
  throwaway keychain in `tests/core/secrets.test.ts`; the Linux and Windows
  backends are pinned by exec-contract tests (argv never carries a value), and
  CI's windows-smoke job runs them.

## 0.6.5 — 2026-09-07

`doctor` now answers "is this install current", one more host CLI reads what the
adapter writes, and 17 more hosts are verified end-to-end without any provider
key. One adapter change (cline), one registry-record change (`frameworkVersion`).

### Added

- **`doctor` version checks** (#333). A new `agent-connector:` group is printed
  first (and is the first bucket in `--json`): the home-bin launcher exists and
  execs an existing CLI (`[FAIL]` when that CLI is gone — hooks, statusline and
  actions would silently stop on every host); the launcher's target is the same
  release as the CLI running doctor; each registered connector was rendered by the
  running release (`connector.json` now records `frameworkVersion` at install);
  and the registered connector version equals the source connector's. Every
  finding is fixable — `upgrade` or `doctor --heal` re-renders, re-registers and
  re-points the launcher. Records written before 0.6.5 carry no stamp and say so.
- **`src/core/version.ts`**: `resolveOwnVersion` (moved from `cli/app`, still
  re-exported there), `versionOfCliEntry`, `cliEntryOfLauncher`.
- **Guide: Operate — doctor, heal, upgrade** (`/docs/guides/operate-connector`,
  #333): the day-two loop, reading doctor output, the three versions doctor
  compares, `--heal` versus `upgrade`, `--probe` / `--explain`, and `uninstall`
  versus `--purge`. Sample output is captured from a real isolated
  `examples/acme-db` install.
- **Key-free verification lane** (#330): `scripts/verify-mock-model-provider.py`
  (a stdlib-only local model speaking OpenAI chat / Responses, Anthropic Messages
  and Gemini generateContent; forced meta-tool sequences for hosts that gate MCP
  tools behind `tool_search` / `use_tool` / `ToolSearch`) plus a probe connector
  whose stdio MCP server logs every `tools/call` and whose hooks log every event.
  Per-host recipes live in `scripts/README.md`.
- **Open Interpreter hooks, skills and memory** (#329): the Rust `interpreter`
  (a Codex fork) is a json-stdio hook host — `hooks.json` next to each config
  layer, `SessionEnd` on top of Codex's events, skills under `.agents/skills`,
  memory in `$INTERPRETER_HOME/AGENTS.md`. Registry: json-stdio 24, mcp-only 10.
- **Host architecture archive** (#327, #328): `/agents` index plus one page per
  adapter with a component diagram, runtime sequence flow, and source-review
  notes, kept in step with the registry by drift tests.

### Changed

- **cline** (#331): the Cline CLI (3.0.x) reads only its own
  `<config>/data/settings/cline_mcp_settings.json` (default `~/.cline`), never the
  VS Code extension's globalStorage file. When `~/.cline` exists the adapter now
  mirrors the MCP entry there and removes it on uninstall; detection also counts
  `~/.cline`. Nothing extra is written on a box without the CLI.
- **`doctor` docs agree** (#333): the README command row, `llms-full.txt` and the
  site CLI reference list the same flags (`--probe --heal --explain --json
  --dry-run`) and describe the version checks; `tests/docs/doctor-docs.test.ts`
  pins all three to the usage string in `cli/app.ts`.
- **Coverage ladder** (#332): the empty `install-doctor` rung is gone, rungs with a
  count of 0 are hidden on `/coverage`, and the snapshot generator rejects any
  ledger result outside the five known values instead of binning it silently.

### Verified

- **22 of 42 hosts `VERIFIED_E2E`** (was 5) — a real headless host turn called
  the connector's MCP tool through the adapter-written config and the hooks
  fired: open-interpreter, grok-build (official 1.0.0 binary), hermes, omp,
  kilo-cli, mimo-code, qwen-code, crush, continue, kimi, grok-cli, openclaw,
  gemini-cli, mistral-vibe, goose, codebuddy, cline (#330, #331). README "By the
  numbers": 29 of 42 hosts driven live, 13 by the install harness.
- Blockers recorded with evidence for the rest: junie (macOS Keychain check),
  pi (no MCP surface), openhands (no PyPI CLI entrypoint), amp / cursor / droid /
  amazon-q (no custom-endpoint setting; need a real login), 13 IDE-only hosts.

## 0.6.4 — 2026-09-05

What an agent's web search, npm search and doc index see when they look for a way
to ship an MCP server to users' agents. No adapter or runtime change.

### Fixed

- **`site/index.html` still told search engines the old promise.** Its `<title>`,
  `<meta name="description">`, Open Graph, Twitter and JSON-LD all read "Deploy one
  MCP to every agent CLI … across the current AI-agent coverage matrix" — the file
  #307 did not touch. The `/coverage` description still said "1k+ star open-source
  agent hosts" after the star floor was removed in 0.6.1. Every one of these now
  states the promise and quotes the registry count (42 agent hosts).
- The last 69 "agent CLI" occurrences in the site — docs, audience cards, snippets,
  the usage track, the connector wizard — say **agent host**; the audience label
  "Agent-CLI user" is **Agent user**.

### Added

- **`tests/docs/site-meta-drift.test.ts`** pins the landing head, JSON-LD, docs
  default description, `/coverage` description, og.png subtitle, npm description
  and keywords, and `context7.json` to `ADAPTER_REGISTRY.length` and rejects the
  stale nouns. The older guard that required the landing to be de-numbered is
  inverted to match.
- **README "Who it is for":** agent-connector is the publisher side of MCP
  distribution — the server's author ships a package that installs itself into
  users' hosts with hooks, skills and a plugin bundle. `add-mcp` and
  `agent-install` are the end-user side; the two compose.
- **`context7.json`** at the repo root: project title, description, the trees
  Context7 should skip (`src`, `tests`, `site`, `scripts`, research notes) and
  usage rules for agents.
- **`docs/ops/agent-discovery.md`:** each discovery surface (web search, npm
  search, Context7, LobeHub, GitHub, `llms*.txt`), its state, and the dashboard or
  command that measures it.

### Changed

- `package.json` description names the hosts an agent searches for and the count;
  keywords 12 → 25 (`publish-mcp-server`, `deploy-mcp-server`, `mcp-distribution`,
  `agent-plugins`, `agent-skills`, `windsurf`, `zed`, `kiro`, `warp`, `cline`,
  `openclaw`, …).

## 0.6.3 — 2026-09-03

The README quotes numbers now, and every one of them is pinned to its source. One
CLI-output wording fix.

### Changed

- **README "By the numbers" table** in the lead: 42 agent hosts; 8 surfaces with the
  per-surface host count (MCP 41, memory 40, skills 34, hooks 31, commands 19,
  subagents 16, actions 9, status line 3); 13 hook events through 3 paradigms
  (23 · 11 · 8); 9 host plugin formats + 2 MCP standard artifacts; 25 of 42 hosts
  verified against the real host binary (5 end-to-end), 17 by the registry install
  harness; one 135-line `defineConnector()` → 64 host-native files in 6 file
  extensions across 41 of 42 hosts at user scope (61 at project scope); 149 test
  files.
- **Two drift tests hold that table to its sources.** `tests/docs/readme-facts.test.ts`
  derives every figure from the registry, the generated capability profiles, the
  verification matrix and the test tree. `tests/docs/readme-footprint.test.ts`
  *measures* the footprint row: it installs `examples/acme-db` through its own bin
  into an isolated HOME once per host, at both scopes, and counts the files that
  appear. `npm run measure:footprint` prints the same JSON.
- Badges: the host badge carries the registry count (was "see /coverage"); the
  package badge says 9 plugin formats + 2 MCP artifacts (was "11 marketplace
  formats", which counted `mcp-server-json` and `mcpb` as marketplaces); the
  surfaces badge carries the count, 8 (it listed six, including a "tools" surface
  that does not exist); the tests badge carries the test-file count.
- The README drift guard is inverted: it used to assert the host badge carried NO
  number; it now asserts the number equals the registry.

### Removed

- The "~20,322 lines → ~76 lines (99.63%)" dogfood claim. It cited reports under
  `docs/research/` that do not exist anywhere in the repository, and re-measuring
  the current context-mode source does not reproduce the figure. A number that
  cannot be re-derived from the repo is not evidence.

### Fixed

- CLI summaries said "to 1 CLI · 4 files. Restart each CLI to load it" and the
  `usage` help said "agent CLI logs"; they say **host** now, like every other surface.

## 0.6.2 — 2026-09-03

Documentation-only. The npm `dist/` is identical to 0.6.1.

### Changed

- `llms.txt` Product Scope states what the SDK does and nothing else. The positioning
  sentences added in 0.6.1 ("the one-line promise is…", "the framing is…") are removed:
  the file is a usage guide, not a place to explain the project to its reader.
- `llms-full.txt` states Xum's user-scope memory target as a rule — `~/.xum/AGENTS.md`,
  or `~/.mux/AGENTS.md` when only that home exists — instead of narrating the rename.
  The `codex-plugin` / `copilot-plugin` alias line is likewise a plain fact.
- `skills/agent-connector/references/package-first.md` showed `^0.4.94` as the
  dependency example. It now tracks the released version: `prepare-release.mjs`
  bumps it alongside the README example and the package-audit test.

## 0.6.1 — 2026-09-03

Corrects what the project says it is — the promise covers every agent **host**, not
every agent CLI — and removes the star curation that was hiding real hosts. The
public wall now shows all 42 registry adapters (was 35). Two paths left behind by
0.6.0's Mux → Xum rename are fixed.

### Changed

- **The promise is "every agent host", not "every agent CLI".** The target is the
  whole class of config-owning surfaces — terminal CLIs, IDE extensions and desktop
  apps alike — so "agent CLI" understated the scope. "Host" is also the correct noun
  against the MCP / Agent Plugins / Agent Skills specs, all of which say *client*.
  Updated in the README headline, the landing hero, the coverage page, the footer,
  `llms.txt`, `llms-full.txt` and the agent-facing skill.
- **Catchphrase: focus on the implementation, not the distribution.** Added to the
  README headline and the footer, and recorded in `PROJECT_MEMORY.md` as the framing
  everything else serves.
- **The connector-free usage track reads agent HOSTS, not agent CLIs.** Its reader
  set covers Cursor IDE, Zed, Kiro, Trae, Warp and Antigravity alongside the
  terminal CLIs, so the docs' "each agent CLI's own session logs" was wrong about
  its own coverage. Grouping is per-host, as `UsageRecord.platformId` always was.
- **Public coverage now equals the registry: 42 hosts (was 35).** Every star floor
  is gone. Stars measure repo popularity, never product reach, and they misrank in
  both directions: a first-party agent whose public repo is an issues tracker
  (JetBrains' Junie, 422) is under-reported, and a closed host has no count at all.
  Once those were conceded, the last floor standing hid Grok CLI (3.4k) and Xum
  (2.0k) while Junie was listed by exemption. `isPublicCoverageHost` keeps one
  clause: an archived upstream never renders. The wall still shows star counts, it
  just does not gate on them. **A host whose upstream has ENDED is removed outright,
  not hidden** — as `roo-code` was in 0.6.0 — so the `archived` check is only a
  safety net for the window before the adapter is cut.
- Breadth is now stated as a goal rather than a side effect: comparing many hosts is
  how the shared patterns get found (the three hook paradigms, the AGENTS.md
  convergence, Agent Plugins as a common bundle).

### Fixed

- **Xum's user-scope memory file was written to the home Xum no longer reads.** The
  0.6.0 rename moved the config home `.mux` → `.xum` and routed the adapter's own
  paths through `xumHome()`, but the AGENTS.md target in `base.ts` stayed hardcoded
  to `~/.mux/AGENTS.md`. It now resolves the way the host does: prefer `.xum`, keep
  an EXISTING `.mux`, default new installs to `.xum`. All three cases are pinned by
  tests.
- **Xum usage totals were read from the legacy sessions directory only.**
  `usage/paths.ts` offered `~/.mux/sessions` alone, so a machine on the new home
  reported nothing. Both roots are offered now; the reader is fail-open and takes
  whichever exists.
- `.gitignore` ignored `.omg/` — a typo for a directory that has never existed —
  which left `.omc/state/`, `.omc/project-memory.json` and `site/.omc/`
  untracked-but-unignored, one `git add -A` away from being committed.

### Verified

- Public roster confirmed against the live star snapshot: registry 42, public 42,
  `hostLifecycle` holding only `gemini-cli=sunsetting`.
- `tests/docs/platform-drift.test.ts` now asserts every non-archived host is public.
  Two star floors have been tried and both were withdrawn; a third has to break a
  test rather than a page.

## 0.6.0 — 2026-09-02

The public host wall now tells the truth: it marks which hosts receive the Agent Plugins 1.0.0 bundle, adds xAI's Grok Build, retires a dead host, and corrects a set of upstream facts that had quietly rotted. The registry goes from 43 adapters to 42; the public wall shows 35 of them.

### Added

- **Agent Plugins marker on the coverage wall.** Each card carries an `AP` badge, filterable by a new Spec row, in three evidence-backed states: `delivered` (we package the spec bundle and a plugin verb we drive installs it — Codex, GitHub Copilot CLI, Kiro, Hermes), `delegated` (same bundle, no headless verb of its own — VS Code / JetBrains Copilot), and `client` (a listed Agent Plugins client whose own format carries hooks and commands, so we ship that — Cursor, OpenClaw). The roster was verified against agent-plugins.org/compatible-clients, which lists nine clients; xAI's "Grok Bot" and Nanoco's "NanoClaw" are deliberately not marked, being different products from our `grok-cli` and `nemoclaw`.
- **New host `grok-build`** — xAI's Grok Build (`xai-org/grok-build`, Apache-2.0), `json-stdio`, full surface coverage. MCP as TOML at `$GROK_HOME/config.toml` under `[mcp_servers.<name>]`, hooks as JSON at `$GROK_HOME/hooks/*.json`, skills/commands/subagents under `.grok/`, memory via `AGENTS.md` — every path byte-confirmed against the upstream repo.
- `hostLifecycle` (archived / sunsetting) with per-host evidence, and a `Sunsetting` badge for hosts a vendor has started winding down.
- A **Host, client, harness** section in the Platforms reference, stating with sources why this project says "host" where vendors increasingly say "harness".

### Changed

- **The public wall is curated, not just star-gated.** Three rules: an archived upstream is never public; independent OSS projects need 5,000 stars rather than 1,000, with a major vendor's flagship agent exempt from the raised floor only (never the base one); and an editorial opt-out handles closed hosts, which have no star signal at all. Adapters, drivers and install behaviour are untouched — this governs public pages only.
- **Mux is now Xum** (`coder/mux` → `coder/xum`). The config home moved `.mux` → `.xum`; root key `servers` unchanged. Xum still reads a legacy home, so the adapter resolves the way the host does: prefer `.xum`, keep an *existing* `.mux` home, default new installs to `.xum`.
- **Codebuff is now Freebuff** (`CodebuffAI/codebuff` → `CodebuffAI/freebuff`). The config contract is unchanged — `.agents/mcp.json`, root key `mcpServers` — so no adapter path moved. The npm package and binary did, so `verify-host.mjs` installs `freebuff`.
- Both platform **ids** stay `mux` and `codebuff`; only the display names changed. Renaming an id would break existing connector configs and telemetry keys for a change users never see.
- Repo pointers corrected for four more renames with no config impact: `sst/opencode` → `anomalyco/opencode`, `All-Hands-AI/OpenHands` → `OpenHands/OpenHands`, `block/goose` → `aaif-goose/goose`, `OpenInterpreter/open-interpreter` → `openinterpreter/openinterpreter`.
- Marketplace hints for `vscode-copilot` / `jetbrains-copilot` now point at the GitHub Copilot CLI driver instead of a manual two-step.

### Removed

- **The `roo-code` adapter**, its usage reader, its tests and every doc reference. `RooCodeInc/Roo-Code` is archived upstream (last push 2026-05-15) and the team pointed users at Cline. **Breaking:** `"roo-code"` is no longer a valid `PlatformId`.

### Fixed

- **Host misdetection between the two Grok hosts.** `grok-cli` and `grok-build` both default to `~/.grok`, and the old adapter detected on the bare directory — so on a Grok-Build-only machine it reported Grok CLI as installed and would have written a config that host never reads. Both adapters now bow out on the sibling's exclusive marker (`user-settings.json` vs `config.toml`).
- Stale documentation counts. `docs/ARCHITECTURE.md` claimed 18/8/9 hook-paradigm hosts against a real 23/8/12, the site quoted a drivable-host count that omitted GitHub Copilot CLI, and an AGENTS.md tally's denominator matched no real number. Every count that can be derived is now pinned by a drift test; the one that could not be derived cleanly was de-numbered rather than guessed.

### Verified

- Live on macOS: `freebuff --help` against the renamed binary (only a `login` command, so the host's placement-only verification lane is unchanged), and `verify-host.mjs grok-build` (`placementOk`, `uninstallClean`).
- Config contracts for Xum and Freebuff read from upstream source (`docs/config/mcp-servers.mdx`, `sdk/src/agents/load-mcp-config.ts`) rather than inferred from the rename.
- Full suite: 147 files, 3481 tests passing; root and site typechecks clean; site build succeeds.

## 0.5.0 — 2026-09-02

Agent Plugins 1.0.0 becomes the single source of truth for every host that speaks the open spec. One `package` run (or one `install --method marketplace`) now produces the bundle Codex, GitHub Copilot CLI, VS Code / JetBrains Copilot, Kiro and Hermes all install, instead of a per-host copy of the Claude plugin tree.

### Added

- `package --format agent-plugin`: a spec-conformant [Agent Plugins 1.0.0](https://agent-plugins.org) package — root `plugin.json` (const `$schema`, slug `name`, `extensions`), `mcp.json` (`stdio` | `streamable-http` | `sse`; the only bundle that also carries REMOTE servers), `skills/<n>/SKILL.md`, and a README. Non-conformant `cwd`/env values are dropped with notes rather than emitted invalid.
- Portable launcher `bin/agent-connector.mjs` inside the bundle. The spec forbids absolute command paths, so the MCP entry runs `node ${PLUGIN_ROOT}/bin/agent-connector.mjs serve …` and the launcher resolves the runtime at run time: `$AGENT_CONNECTOR_HOME_BIN` → the stable home binary → `agent-connector` on PATH → `npx @ken-jo/agent-connector@^<version>`. No global install is required for telemetry to carry through; stdio, signals and exit codes pass straight through.
- Data-driven client extension namespaces (`CLIENT_NAMESPACES`) for the surfaces the spec leaves client-specific: `com.github.copilot/` (hooks routed through the `${PLUGIN_ROOT}` launcher, `agents/<n>.agent.md`, `commands/<n>.md`; read by Copilot CLI, VS Code and JetBrains) and `com.openai/` (hooks, pointed at by `plugin.json` `extensions["com.openai"].hooks`, which Codex parses as its manifest overlay). Clients ignore namespaces they do not own.
- `hostHint` on `packageConnector` / `EmitContext`: marketplace drivers pass their platform so the MCP entry carries `--host` for telemetry attribution and only the namespace that host reads is restamped.
- Local marketplace catalogs at `<out>/.claude-plugin/marketplace.json` and `<out>/.agents/plugins/marketplace.json`, so `copilot plugin marketplace add <out>` / `codex plugin marketplace add <out>` + install-by-name work straight from `package` output.
- `DEFAULT_PACKAGE_FORMAT`, `LEGACY_FORMAT_ALIASES` and `resolvePackageFormat()` exported from `core/package`.

### Changed

- **`package` default format is now `agent-plugin`** (was `claude-plugin`); `--format all` emits 9 host formats. Claude Code, Antigravity, Gemini CLI, Qwen Code, Droid, Kimi and OpenCode/Kilo/Pi keep their native formats.
- The `codex` and `copilot-cli` marketplace drivers stage the `agent-plugin` bundle (staged-bundle marker: root `plugin.json` carrying the Agent Plugins `$schema`). `MARKETPLACE_FORMAT_BY_PLATFORM` routes `codex`, `copilot-cli`, `vscode-copilot`, `jetbrains-copilot`, `kiro` and `hermes` to `agent-plugin`; Cursor keeps `cursor-plugin` and OpenClaw `claude-plugin` because their own docs say the client-specific format is the one that carries hooks and commands.
- `package` prints the drivable `install --method marketplace --targets …` hint for both `agent-plugin` (codex, copilot-cli) and `claude-plugin` (claude-code).
- README, `llms-full.txt`, `docs/ARCHITECTURE.md`, the site packaging guide and format table, and `docs/host-verification-results.csv` describe the new default and the unified routing.

### Removed

- The `codex-plugin` and `copilot-plugin` formats (per-host copies of the Claude tree with a renamed manifest dir or a `--host` restamp). The names still parse everywhere a format is accepted and resolve to `agent-plugin` with a deprecation line, so existing scripts keep working.

### Verified

- Live on macOS in isolated homes: codex-cli 0.149.0 (`plugin marketplace add` → `plugin add` → `plugin list` installed/enabled), GitHub Copilot CLI 1.0.80 (`plugin marketplace add` → `plugin install` → `plugin list`), Hermes `plugins doctor`, and the full `install --method marketplace --targets codex,copilot-cli` → `doctor` → `uninstall` round trip with zero residue.

## 0.4.100 — 2026-07-02

Automated release preparation since v0.4.99.

### Changed

- fix(release): support protected branch publishing
- fix(release): refresh generated status before gate
- chore(verification): expand live host coverage
- chore(site): refresh coverage star snapshot
- ci: reset release runner before status refresh
- ci: handle protected release status refresh
- ci: clarify npm release auth setup
- ci: support npm trusted publishing
- ci: add automated release workflow

## 0.4.99 — 2026-07-01

Statusline and action SDK hardening, plus coverage-page usability updates.

### Added

- Added stronger statusline/action SDK contracts, validation, and test helpers for hosts that expose runtime-dispatched UI affordances.
- Added coverage filters for run type, server type, tier, and surface so the public matrix can be narrowed by combined conditions.

### Changed

- Kept promoted OSS hosts such as Codex CLI in the Frontier band while still showing their actual GitHub star counts.
- Updated agent guidance, `llms.txt`, `llms-full.txt`, and the sample app to reflect the statusline/action surfaces without overloading the concise LLM map.

### Fixed

- Fixed mobile overflow on the wizard page.
- Corrected Hermes Agent and Kiro coverage metadata to use their public product/source repos.

## 0.4.98 — 2026-06-30

Documentation and site polish for the beginner onboarding release.

### Added

- Added deeper beginner guide pages and a demo-lab path for first MCP server, host connection, hooks, HUD/statusline, actions, commands, skills, subagents, and memory concepts.
- Added a dedicated `/telemetry` page and header entry so token telemetry can be linked independently from the landing page.
- Added public coverage filtering that keeps the homepage focused on closed-source flagship hosts and 1k+ star open-source hosts while preserving the full registry in developer docs.

### Changed

- Renamed the header matrix entry to Coverage, simplified header navigation, and split the footer into a three-column layout.
- Refined docs sidebar typography, table/code-block spacing, and beginner copy structure for easier scanning.
- Expanded statusline and action surfaces across supported host CLIs with matching runtime and SDK tests.

### Fixed

- Removed stale public host-count copy after filtering lower-star adapters from public-facing coverage.
- Preserved package audit and release status checks across the site build after the docs and routing changes.

## 0.4.97 — 2026-06-29

Release preparation for the public docs and Windows-safe verification path.

### Added

- Added the beginner guide surface for agent-connector and MCP concepts, with room to expand host CLI roles, hooks, HUD behavior, actions, and special features.
- Added release status and package-audit generated surfaces used by the site and release checks.

### Fixed

- Made symlink-focused tests tolerate local environments that cannot create symlinks, while preserving the existing assertions when symlink setup is available.
- Isolated Windows `APPDATA` and `LOCALAPPDATA` in the shared test harness and registry roundtrip tests so adapter tests cannot read or write real user config roots.
- Kept framework backup files out of native placement assertions in install/uninstall roundtrip coverage.

## 0.4.91 — 2026-06-21

The **surface-broadening** release: **7 new host platforms (35 → 42)** plus wider coverage of
the statusline and actions surfaces. Every new host was verify-first (MCP path / root key / hook
format byte-confirmed from the host's official repo/docs); auth-gated hosts ship at the honest
placement ceiling. (12 PRs; **42 platforms, 3273 tests.**)

### Added — 7 new platforms

- **OpenHands** (All-Hands-AI) — MCP (`~/.openhands/mcp.json`) + Claude-compatible `.openhands/hooks.json` hooks. (#240)
- **Tencent CodeBuddy** — Claude Code fork; MCP + Claude-shaped hooks (byte-confirmed from the shipped bundle). (#241)
- **Grok CLI** (community `grok-dev`) — MCP (`~/.grok/user-settings.json`, nested `mcp.servers`) + Claude-shaped hooks. (#242)
- **Devin CLI** (Cognition) — MCP (`~/.config/devin/config.json`) + Claude-compatible hooks. (#243)
- **Open Interpreter** — Codex-fork; TOML MCP (`~/.openinterpreter/config.toml`, mcp-only). (#244)
- **JetBrains Junie** — MCP (`~/.junie/mcp/mcp.json`), mcp-only; distinct from `jetbrains-copilot`. (#245)
- **Mistral Vibe** — TOML `[[mcp_servers]]` array-of-tables MCP (`~/.vibe/config.toml`), mcp-only. (#246)

### Added — surface coverage

- **statusline** now covers **antigravity-cli** (agy) — first-party documented payload, live-verified against a real `agy` session (2 → 3 hosts). (#236)
- **actions** now covers **pi** (`pi.registerCommand` extension), **zed** (`tasks.json` exec tasks), and **kiro** (`.kiro/hooks` Manual-Trigger shell commands, project-scope) (5 → 8 hosts). (#237, #238, #239)

### Changed

- jetbrains-copilot: dropped the dead `workspace_roots` hook-input fallback (the VS Code `.github/hooks` surface sends only `cwd`; parity with vscode-copilot). (#234)

## 0.4.79 — 2026-06-21

Follow-up to the DX-honesty release — a codex telemetry fix, a remote-transport
telemetry signal, and live-smoke harness expansion. (4 PRs; **35 platforms, 3018 tests.**)

### Fixed

- **codex telemetry under an overridden data root.** codex strips the environment of MCP
  server children, so the telemetry serve-wrap's `agent-connector serve` child didn't inherit
  `AGENT_CONNECTOR_DATA_DIR` and died "Connector not registered" when the data root was
  overridden. The wrap now passes `serve --data-dir <root>` explicitly (gated on a non-default
  root, so default installs stay byte-identical); host-agnostic. Live-verified before/after on
  codex-cli 0.141.0. (#231)

### Added

- **install — note when a remote-transport server skips per-tool telemetry.** A remote
  (http/sse/ws) MCP server registered with telemetry enabled now emits an install-time `warn`
  ("telemetry not captured — stdio-only") instead of silently producing an empty ndjson. (#230)
- **`scripts/verify-host.mjs` — antigravity-cli (agy) + codex deep-verb live-smoke lanes.**
  Two more authed-runtime lanes for the MANUAL harness, each live-verified: agy fires
  PreToolUse/PostToolUse; codex fires all 5 events (via `--dangerously-bypass-hook-trust` —
  codex requires persisted hook trust). Not wired into CI. (#229, #232)

## 0.4.75 — 2026-06-20

The **DX-honesty** release: the framework now surfaces a visible signal everywhere a
host can't honor a declared surface — no more silent failures — plus a committed live-smoke
harness and a real copilot-cli hook-reply fix. (8 PRs; **35 platforms, 3003 tests.**)

### Fixed

- **copilot-cli — a PreToolUse `deny` now actually blocks the tool.** `formatReply` emitted
  a nested `hookSpecificOutput` shape, but Copilot CLI 1.0.63 reads the decision FLAT at the
  top level (`{permissionDecision, permissionDecisionReason, modifiedArgs?}`); and parseEvent
  read snake_case PreToolUse input while the host sends camelCase (`toolName`, JSON-string
  `toolArgs`). Both fixed and live-verified (the deny now blocks). `canInjectSessionContext`
  demoted to false (1.0.63 has no `additionalContext`). (#220)
- **Hooks — a declared event a host can't fire is never silently dropped.** It now surfaces a
  visible `skip` ChangeRecord (exit-0-preserving) instead of vanishing at install, centralized
  via a default-preserving `unmappedAction` seam; the never-silent invariant is enforced
  fleet-wide over all 13 events. (#224)
- **install — warns when an unset `${env:VAR}` would bake an empty secret** into a
  literal-resolving host config (gated by a new `nativeServerEnvInterpolation` capability on the
  5 native-interpolation hosts). (#225)
- **doctor — `doctor --connector <bad-path>` now errors loudly** (exit 2) instead of silently
  reporting on the registered connectors; the implicit auto-discovery fallback is preserved. (#227)

### Added

- **`agent-connector doctor --explain`** — a per-`(host, event)` honored/degraded/dropped
  diagnostic (simulate()-backed), with scope-aware exit semantics (a healthy `targets:auto`
  hooks connector exits 0; an explicitly-targeted *degraded* host exits non-zero). Also fixes
  `explain()`'s hooks **false-green** (it judged the surface by an OR across all events; now
  per-declared-event via `hostCanFireEvent`, which also fixed a latent `postCompact` omission). (#226)
- **`scripts/verify-host.mjs` deep-verb live-smoke lanes** — a committed, repeatable, MANUAL
  (not-CI) harness that drives real authed host CLIs to OBSERVE behavior: mcp tool-load/tool-call,
  per-tool telemetry capture, hook fire + reply-honored, content surfaces, and the full
  install/update/doctor/uninstall lifecycle — with an auth-preserving sandbox + a zero-dep MCP
  echo fixture. (#221)

### Docs

- Runnable `examples/acme-db` (real stub server + package.json), removed the fictional
  `@acme/db-mcp` reference, added a "write your MCP server" on-ramp + the context-mode dogfood
  evidence (~20,322 → ~76 LOC), fixed the version pin. (#222)
- Site: responsive "Two audiences, two tracks" / WHO IT'S FOR section on mobile. (#223)

## 0.4.67 — 2026-06-20

### Fixed

- **copilot-cli — hooks now actually fire.** The adapter wrote `matcher: ""` on every
  hook entry, but GitHub Copilot CLI's hook schema is `matcher: z.string().min(1).optional()`
  — an empty string **fails validation**, so the CLI discarded the *entire* hook file and
  registered zero hooks. Live-verified on CLI 1.0.63 (authenticated session): omitting the
  matcher makes the hook fire. The key is now omitted when empty (at all write sites + the
  uninstall rebuild), and uninstall deletes the empty stub. This was the real reason
  copilot-cli hooks never ran — the earlier camelCase event-key change (#216) is
  canonical-form cleanup, not the cause (both casings work; the hooks schema is
  `.passthrough()`). (#218, #216)
- **antigravity — read the real *nested* hook stdin shape** (`toolCall.name` / `toolCall.args`,
  `conversationId` → sessionId, `workspacePaths[0]` → projectDir, PostToolUse `error`),
  not the flat Claude-shaped fields the host never sends; `antigravity-cli` inherits the fix. (#215)
- **jetbrains-copilot — PostToolUse reads `tool_response`** (the VS Code `.github/hooks`
  dialect it aliases — not the terminal CLI's `tool_result`), dropping the dead
  `tool_output`/`error_message` fallbacks. (#217)
- **CLI uninstall — validate the connector id at the command boundary**, closing a narrow
  path-traversal window on the explicit `--targets` marketplace-uninstall path (the #197/#199
  security follow-up). (#214)

### Internal

- Sync `package-lock.json` to the released version. (#213)

**35 platforms, 2929 tests.**

## 0.4.61 — 2026-06-20

### Fixed — hook wire-contract "false friends" (12 adapters)

A deep, source-verified audit of every adapter's `parseEvent` uncovered a recurring bug
class: an adapter reading Claude Code-shaped hook-stdin field names that the host does
**not** actually emit, so user-facing data (tool output, the user prompt, subagent
identity, failure text) was silently dropped or left empty. Every fix was verified
against the host's **primary source** (its docs or source code) and independently
reviewed; the per-host byte-oracle suites confirm only the runtime parse changed.
Following **kimi** (0.4.44), this release corrects:

- **gemini-cli** — PostToolUse output lives in `tool_response` (`llmContent`/`returnDisplay`), not `tool_output`. (#198)
- **goose** — the UserPromptSubmit prompt rides on `message`, not `prompt`; now reads goose's real `HookContext` struct and drops the phantom fields. (#200)
- **copilot-cli** — VS Code dialect: `tool_result.text_result_for_llm`, `agent_name`, base `transcript_path`; removed the phantom Claude-shaped reads. (#201)
- **cursor** — SubagentStop `summary`, PostToolUseFailure bare `duration`; SessionStart sends no `source`. (#202)
- **hermes** — the host nests per-event kwargs under an `extra` envelope (tool result, subagent child id, session-end flags). (#204)
- **codex** — PostToolUse `tool_response` is a typed value; `is_error` is derived from it. (#205)
- **amp** — the ts-plugin bridge now projects `event.message`→prompt and `event.output`→toolOutput. (#206)
- **openclaw** — the ts-plugin bridge extracts `targetSessionKey` as the subagent_ended identity. (#207)
- **amazon-q** — no `session_id`/`source`/`stop_hook_active` on the wire (documented host gaps). (#208)
- **kiro** — Stop carries `assistant_response`, not `stop_hook_active`. (#209)
- **droid** — SubagentStop carries no `last_assistant_message`; phantom reads removed. (#210)
- **vscode-copilot** — PostToolUse is success-only; removed the phantom reads. (#211)

### Security

- Reject path-traversal connector ids before any record-path construction, and warn-skip
  symlinked write paths across the JSON/TOML/YAML config writers, managed-block files,
  the memory ledger, and framework state (home-bin, connector records, marketplace
  state, configPatch ledger). (#197, #199)

### Added

- **Contributor infrastructure**: `CONTRIBUTING.md` (the verify-first golden rule, the
  single-fork test discipline, the new-host checklist, and the cross-cutting-change
  policy), GitHub issue + PR templates (incl. a host-adapter-request form), and
  `SECURITY.md`. Repo settings refreshed (description, homepage, Discussions, labels,
  branch protection). (#191, #192)

### Internal

- Preserve Vite's auto workspace-root detection when extending Vitest `server.fs.allow`
  for generated temp fixtures (declares `vite` as a direct dev dep for the
  `searchForWorkspaceRoot` import — already a deduped transitive dep). (#203)

**35 platforms, 2916 tests.**

## 0.4.44 — 2026-06-20

### Fixed

- **kimi** — the hook-stdin parser (`parseEvent`) read three field names that don't
  match what Kimi Code actually emits, each silently producing empty/dropped data
  (verified against MoonshotAI/kimi-code source + independently reviewed):
  - **UserPromptSubmit** `prompt` is a `ContentPart[]` array (`[{type:'text',text}]`),
    not a string — the parser only accepted a string, so the prompt was always `""`.
  - **PostToolUse** sends tool output in `tool_output` (string), not `tool_response`
    (which has zero hits in Kimi's source — a Claude Code false-friend) — so the tool
    output was always dropped.
  - **PostToolUseFailure** `error` is a `KimiErrorPayload` object `{code,message,…}`,
    not a string — so the error was always `""`.

  Fix retypes `KimiHookInput` and adds `extractPromptText` / `extractErrorMessage`
  helpers (both keep a defensive string branch — SubagentStart's `prompt` and
  PermissionResult's `error` are genuinely strings). Regression tests cover all three
  shapes plus the empty/non-text/null branches. (#189)

## 0.4.43 — 2026-06-19

A per-host adapter correctness wave: a 35-host audit (dynamic workflow, every
finding adversarially verified against the host's PRIMARY source) surfaced real
bugs in 12 adapters, each fixed as its own PR with a regression test and an
independent review. The recurring lesson — verify, don't assume: roo-code, kiro,
kimi, goose, and codex all turned out DIFFERENT from the audit's surface guess.
**35 platforms**, **2839 tests**. Patch bump sized to the merged-PR count since
0.4.26 (26 + 17 PRs = 43).

### Adapter fixes — config that the host wouldn't load / silently no-op'd

- **cursor** — the package (marketplace/plugin-bundle) emitter wrote `hooks.json`
  in the Claude shape (PascalCase keys, nested entries, no `version`); now emits
  Cursor's flat shape, single-sourced from the install adapter so the two can't
  drift. (#173)
- **qwen-code** — `deny` on Stop / UserPromptSubmit / PostToolUse emitted
  `permissionDecision` (which the host ignores for those events) → silent no-op;
  now uses the top-level `{decision:"block"}` shape, verified against qwen's
  hooks.md. (#175)
- **roo-code** — remote MCP entry lacked the required `type`; Roo Code's schema
  uses the **hyphenated `"streamable-http"`** (not cline's camelCase) and rejects
  any untyped url config, so every remote server was rejected. (#180)
- **kiro** + **amazon-q** — the context reply emitted a fabricated
  `hookSpecificOutput` JSON envelope; both hosts actually read hook context as
  **plain stdout** (verified against kiro.dev and AWS docs), gated to
  agentSpawn/userPromptSubmit. (#181, #186)
- **goose** — advertised `sse`/`http` but always wrote a stdio entry (empty `cmd`
  for remote); now renders remote as Goose's live `streamable_http` (`uri`), drops
  the dead `sse` transport. (#184)
- **kimi** — install scope was incoherent; verified per-surface against the kimi
  source (mcp.json + skills are project-aware, config.toml is user-only) and made
  `getConfigDir`/`getHookConfigPath` consistent. (#182)

### Adapter fixes — paths, capabilities, residue

- **kilo-cli** + **crush** — honor `$XDG_CONFIG_HOME` for the user config dir
  (default case byte-identical); plus a test-harness fix so `freshProject` sandboxes
  `$XDG_CONFIG_HOME` (CI runners leak it). (#179, #183)
- **vscode-copilot** — uninstall deletes the empty connector hooks file + dir
  instead of leaving an orphan `{version,hooks:{}}` shell. (#177)
- **copilot-cli** — warn-skip capability-unsupported hook events (PostCompact)
  instead of writing a dead entry. (#178)
- **hermes** — clamp the per-hook timeout to the documented `[1, 300]`s range. (#185)
- **codex** — `canModifyArgs` enabled (PreToolUse `updatedInput` rewrite, release-
  verified stable since codex rust-v0.131.0, emitted as the required
  `permissionDecision:"allow"`+`updatedInput` pair) + `additionalContext` broadened
  to PreToolUse; `canModifyOutput` confirmed correctly false. (#187)

### Site + docs

- Landing "Coverage" wall grouped by **form factor** (CLI / IDE extension / app),
  with a registry-derived drift guard. (#168)
- Mobile horizontal-scroll fixed (`min-w-0` on three command boxes); the runtime
  Statusline/Actions surfaces set apart on the wall. (#169, #170)
- Dev-docs consistency sweep — 32 fixes + registry-derived drift guards so the
  counts/lists can't rot again. (#171)

## 0.4.26 — 2026-06-19

Post-0.4.8 wave: new host capabilities, correctness fixes surfaced by a fresh
full-host verification campaign, and the committed verification tooling itself.
**35 platforms**, **2794 tests**. Patch bump sized to the merged-PR count since
0.4.8 (8 + 18 PRs = 26).

### Host capabilities

- **Amazon Q — hooks surface** (mcp-only → json-stdio). The agent hook triggers
  (`agentSpawn` / `userPromptSubmit` / `preToolUse` / `postToolUse` / `stop`) are
  wired into the built-in `q_cli_default` agent file via the JSON-over-STDIN +
  exit-code contract (mirrors the sibling AWS host kiro). (#143, closes #22)
- **Amazon Q — agents content surface.** Connector subagents render to
  `cli-agents/<name>.json` agent definitions; the `tools`/`allowedTools` `*`
  wildcard asymmetry is honored and a reserved-name guard protects the hooks
  agent file. (#148)
- **MiMoCode — Stop.** Canonical `Stop` wired to the OpenCode-family `session.idle`
  event, matching the kilo/kilo-cli precedent. (#144)

### Fixes

- **openclaw** — the generated plugin manifest now emits the required
  `configSchema`, so `openclaw config validate` accepts the plugin (it was
  rejected before, so the plugin never loaded). (#147)
- **kimi config dir** — corrected `~/.kimi` → `~/.kimi-code` and dropped the
  non-existent `$KIMI_HOME` (official-docs-verified); the adapter writer and the
  Kimi Code CLI now resolve the same dir. (#151)
- **kimi usage reader** — now covers BOTH Moonshot products: Kimi CLI (`~/.kimi`,
  `StatusUpdate` snapshots, message-id dedup) and Kimi Code (`~/.kimi-code`,
  `usage.record` deltas, summed) — the latter parsed per the readable upstream
  source, with the Kimi CLI path kept byte-identical. (#152, #158)
- **content surfaces** — reject symlinked target paths. (#154)
- **statusline** — lazy-load the telemetry usage summary. (#161)

### Verification (tests + tooling)

- **install-roundtrip harness generalized to all 35 hosts** — a registry-driven
  `describe.each` drives the real `installConnector` → `uninstallConnector` into
  an isolated HOME for every adapter and asserts on-disk placement + zero residue
  (binary-free). (#145)
- **`scripts/verify-host.mjs`** — a committed live host-CLI driver plus
  reproducible pinned-binary install lanes; 20 host CLIs live-verified across the
  config-acceptance / live-hook-firing / install-placement tiers. (#146, #149, #150)

### Internal / docs

- marketplace drivers derived from the adapter registry. (#163)
- dev-dependency audit advisories cleared. (#159)
- surface-support descriptions + README refreshes — paradigm table, stale test
  count, and the verification section. (#156, #165, #166)

## 0.4.8 — 2026-06-18

The second consolidation wave. One user-facing correctness fix (codex
`$CODEX_HOME` resolution); everything else is **byte-identical** internal
dedup — every migrated host's existing test suite passes unchanged, and the
generated artifacts are verified equal to the prior output byte-for-byte.
**35 platforms**, **2710 tests**. No new host features, so the patch stays a
single increment (0.4.7 → 0.4.8).

### Fixes

- **codex `$CODEX_HOME` is now resolved consistently.** The codex config
  **writer** (where the MCP server entry is written) and the marketplace
  **detection probe** (where an existing install is found) previously resolved
  `$CODEX_HOME` with different rules, so a tilde (`~/cx`) or relative
  (`rel-codex`) value made them target different directories — the writer could
  land a `config.toml` somewhere the probe never looked. Both now route through
  one `codexConfigHome()` resolver (tilde-expanded, then resolved; empty/unset →
  `~/.codex`). Absolute, already-canonical `$CODEX_HOME` values are unaffected.
  (#138)

### Internal — shared engines, wave 2 (behavior-preserving)

Continuing the 0.4.7 consolidation: per-host logic that had been hand-rolled
across adapters is lifted into shared, audited helpers. Every migration is
**byte-identical**, verified by the host's own unedited test suite plus
independent review:

- **`renderSkillMd` / `renderSubagentMd`** — the skill- and subagent-markdown
  emitters, adopted across 22 hosts (rank 4). (#135)
- **`renderCommandMd` (parameterized) + `renderOpenCodeSubagentMd`** — the
  command-markdown emitter gains an `includeToolsAndModel` switch, and the
  OpenCode-shaped subagent renderer is shared (rank 5). (#136)
- **`core/host-paths.ts`** — shared OS user-config-base resolvers
  (`xdgConfigHome` / `roamingAppData` / `localAppData` / `codexConfigHome`),
  adopted in 4 hosts; the codex resolver also backs the fix above (rank 7).
  (#137)
- **`buildWrappedStdio`** — the telemetry serve-wrap decision (route a stdio
  command through `serve --connector` when telemetry is on, else pass through),
  lifted out of 31 adapters into one `core/spawn.ts` helper; each host keeps its
  own command/args seeding and entry shaping (rank 6). (#140)
- **`normalizeSessionSource`** — the SessionStart `source` normalizer, lifted
  into `claude-code/wire.ts` and shared by 15 hosts (rank 8). (#139)
- **`renderBridgePrelude`** — the byte-identical head of every ts-plugin host's
  generated plugin module (the `HOME_BIN`/`CONNECTOR_ID` consts + the cross-OS
  `bridge()` entrypoint), extracted into `core/ts-plugin-bridge.ts` and adopted
  by 6 ts-plugin hosts; `openclaw`'s wrapper-variant bridge is intentionally
  left as-is (rank 9). (#141)

This completes the commonization arc begun in 0.4.7 (ranks 1–9).

## 0.4.7 — 2026-06-18

A correctness fix plus a large internal consolidation. The one user-facing
behavior change is the malformed-root config guard (below); the engine
extractions are **byte-identical** refactors — every migrated host's existing
tests pass unchanged — and the rest is test-suite infrastructure.
**35 platforms**, **2701 tests**. No new host features, so the patch stays a
single increment (0.4.6 → 0.4.7).

### Fixes

- **Malformed config root keys no longer cause silent data loss or crashes.**
  When a user had hand-edited an MCP **server** config so the root key
  (`mcpServers` / `servers` / `mcp` / `context_servers` / …) was the wrong type —
  an array or a primitive — installing a server bolted a named property onto it
  that `JSON.stringify` silently dropped (reported as a false `create`), or threw
  under strict mode on a primitive. The same bug class lived on the **hook**
  config root and its per-event buckets. Both are now guarded across the whole
  fleet: JSON object-map hosts **warn-and-skip** (your file is left untouched with
  an actionable message); TOML/YAML hosts (codex, goose) coerce a malformed root
  to a fresh container — never throw, never silently drop. Well-formed configs are
  byte-for-byte unchanged. (#122, #123)

### Internal — shared engines (behavior-preserving)

The per-host config-write logic that had been hand-rolled across adapters is now
consolidated into shared, audited engines. Every migration is **byte-identical**,
verified by the host's own unedited test suite plus independent review:

- **`core/object-map.ts`** — a format-agnostic upsert/remove engine that owns the
  create/skip/update decision plus the overwrite- and malformed-root guards. The
  26 JSON server hosts bind it (on-disk output unchanged); **codex** (TOML) and
  **goose/hermes** (YAML) bind it through a codec, deleting their hand-rolled
  loops. (#124, #126)
- **`core/hook-array.ts` + a `HookMergeDescriptor` orchestration** — the
  hook-config merge (create/skip/update + inner-strip uninstall) for six hosts —
  **claude-code, droid, cursor, qwen-code, codex, goose** — now flows through one
  engine; each host supplies only a descriptor of its observable strings and
  ownership predicates. Hosts with genuinely divergent shapes (gemini-cli,
  antigravity(+cli), jetbrains-copilot, kimi) stay hand-rolled by design. (#127–#133)

### Tests

- **One file per host.** Every adapter now has a single
  `tests/adapters/<host>.test.ts` on a shared harness (`tests/support`), and the
  cross-cutting batch files were dissolved into **registry-driven contracts**
  (`tests/contracts/*.contract.test.ts`, `describe.each(ADAPTER_REGISTRY)`) so
  adding or removing an adapter auto-applies the same coverage. (#81–#121)
- New correctness contracts (`root-key-malformed`, `hook-root-malformed`) and
  per-host detail-string pins lock the fixes above against regression.
- Marketplace tests consolidated with install-verification; a headless CLI
  install smoke suite (`tests/integration/cli-install-smoke.test.ts`).

## 0.4.6 — 2026-06-17

The Tier 1–3 surface-gap supplementation — bundled into one PR (#78) but covering
**five distinct host-feature work-units**, so the patch jumps 0.4.1 → 0.4.6
(+1 per unit): codex HTTP MCP · amp ts-plugin · openclaw+nemoclaw hooks ·
kilo+kilo-cli hooks · codebuff subagents. Every change was verified against
a primary source — official docs or a **live host binary** — before implementation;
candidates that could not be verified are documented as honest defers, not guessed.
**35 platforms**, **2169 tests** (2170 on Windows). Final adversarial review vs
0.4.1 returned 0 blockers / 0 majors.

### MCP transport

- **codex** now registers **streamable-HTTP** MCP servers in `config.toml`
  (`[mcp_servers.<id>]` `{ url, bearer_token_env_var?, http_headers? }`, no
  explicit transport key — codex infers it from `url`). Previously every non-stdio
  transport was silently skip-warned despite the advertised `http` capability.
  Verified against a live `codex-cli 0.139.0` (`codex mcp add … --url …
  --bearer-token-env-var …`); `AuthSpec.bearerEnv → bearer_token_env_var`,
  `ServerDef.headers → http_headers`. sse/ws stay report-don't-drop skip-warns.

### Hooks

- **amp**: mcp-only → **ts-plugin**. Loads a generated `.amp/plugins/<id>.ts`
  wiring the five `amp.on` lifecycle events with a canonical analog —
  `session.start`→SessionStart (id = `event.thread.id`), `agent.start`→
  UserPromptSubmit, `tool.call`→PreToolUse (blocks via amp's documented
  `{ action: "reject-and-continue" }` union), `tool.result`→PostToolUse, and
  `agent.end`→Stop. No `session.end` exists, so SessionEnd is an honest gap.
  `tool.result`'s replacement object shape is undocumented, so PostToolUse is
  observe-only (`canModifyOutput:false`) rather than ship a guessed mutation.
  Verified against ampcode.com/manual.
- **openclaw + nemoclaw**: **UserPromptSubmit** (→ `before_prompt_build`, per-turn
  context injection, coexisting with the one-time SessionStart context) and
  `supportsNativeHooks`. nemoclaw inherits the whole machinery.
- **kilo + kilo-cli**: **UserPromptSubmit** (→ `chat.message`),
  **PermissionRequest** (→ `permission.ask`, mutates `output.status`), and
  **Stop** (→ `session.idle`, via the generic `event` hook). Verified against
  kilo.ai/docs.
- **opencode**: a forward-migration TODO for a native SessionStart hook
  (anomalyco/opencode #14808/#5409); the surrogate stays correct until then.

### Subagents

- **codebuff** now emits native `.agents/<id>.ts` AgentDefinition modules
  (`export default` object, no type-only import; `model`/`toolNames` omitted when
  the connector declares none — nothing fabricated). Verified against
  codebuff.com/docs.

### Verified non-gaps / honest defers (documented, not implemented)

- **windsurf actions** — Cascade workflows are manual-only prompt macros (already
  covered by `supportsCommands`); an "actions" surface would be a degraded
  duplicate.
- **kimi plugins** — covered by `package --format kimi-plugin`; a runtime install
  surface is below the ≥3-host promotion bar.
- **grok / droid-statusline / cursor-statusline** — need a live host binary to
  confirm the contract; deferred until that access exists.

## 0.4.1 — 2026-06-16

A hooks-depth release: the lifecycle-hook model is completed across every
paradigm, a full fleet surface-gap audit was primary-source-verified and its real
gaps supplemented (10 false-positives rejected with evidence), and **Continue**
graduates from mcp-only to a full hooks host. **35 platforms**, **2109 tests**,
verified end-to-end against real host CLIs.

### Continue — mcp-only → json-stdio hooks

- **continue** now installs a Claude-Code-compatible lifecycle-hook layer
  (`~/.continue/settings.json`, separate from the MCP `config.yaml`): the 12
  canonical events Continue supports + PreCompact, plus a nativeHooks passthrough
  for its 5 host-specific events (ConfigChange / TeammateIdle / TaskCompleted /
  WorktreeCreate / WorktreeRemove). The MCP install is byte-untouched
  (continuedev/continue PR #11029, primary-source verified).

### Hook-event model — completed across paradigms

- **PostCompact** joins the normalized union (13 canonical events).
- **vscode-copilot** / **jetbrains-copilot**: a post-execution / turn-control deny
  (PostToolUse / UserPromptSubmit / Stop / SubagentStop) now blocks via the
  top-level `{decision:"block"}` contract — a `permissionDecision` there was a
  silent no-op. jetbrains-copilot reaches full vscode-copilot parity (SessionEnd,
  UserPromptSubmit, ErrorOccurred nativeHook).
- **nativeHooks** opt-ins for host-specific events with no canonical analog:
  copilot-cli + jetbrains-copilot (`ErrorOccurred`), qwen-code (`TodoCreated` /
  `TodoCompleted` / `StopFailure`), and — via the generated ts-plugin bridge —
  omp (`agent_start` / `turn_*`) and opencode (25+ host events).
- **goose** (SessionEnd / UserPromptSubmit / Stop), **qwen-code** (PostCompact),
  **opencode** (PermissionRequest → `permission.ask`), and **mimo-code**
  (UserPromptSubmit → `chat.message`) wired.

### MCP transport correctness

- **openclaw** / **nemoclaw** emit the canonical `streamable-http` remote literal
  (the validator rejects a bare `http`); **omp** emits the required `type`
  discriminator (a type-less remote entry was mis-parsed as stdio); **hermes**
  registers remote HTTP servers (advertised but previously skipped); **copilot-cli**
  adds the legacy `sse` transport.

### Content surfaces

- **windsurf** commands (workflows: `.windsurf/workflows` + `~/.codeium/windsurf/
  global_workflows`) and skills (`.windsurf/skills` + the global dir), workspace +
  user scope, honoring the documented 12,000-char workflow limit.

### Surface-gap audit + verification

- A full fleet surface-gap audit (all hosts) was primary-source-verified before any
  fix: 17 real gaps supplemented, 10 false-positives **rejected with evidence**
  (e.g. amazon-q / cline hooks, gemini AfterAgent ≠ Stop), and the genuinely-
  deferred items documented under `docs/research/audits/`.
- A real-CLI runtime-verification harness validated hook dispatch end-to-end as
  real processes against installed host CLIs.
- Hardening: `hooks:false` now reliably disables canonical handlers on the ts-plugin
  hosts even when a plugin is synthesized for actions (openclaw/nemoclaw).

### Docs

- Adapter capability comments corrected (codebuff subagents, cursor native hooks,
  amazon-q agents/prompts); paradigm tables + event/platform counts synced across
  README, llms.txt, `types.ts`, and the hooks matrix.

## 0.4.0 — 2026-06-15

The largest release since the public launch: **29 → 31 platforms**, ten
host-gap content surfaces closed, three new declarable surfaces (statusline,
actions, plus the Connector SDK), and a HostCtx unification. Natively verified
on Linux, Windows, and macOS (**1727 tests**), with live install + activation
against real host CLIs.

### Platforms — 29 → 31 (MiMoCode + NVIDIA NemoClaw)

- **mimo-code** — Xiaomi MiMoCode (`@mimo-ai/cli`, bin `mimo`), an OpenCode
  fork. STANDALONE `ts-plugin` adapter (OpenCode's module-const HOST binding
  can't be cleanly subclassed): config `~/.config/mimocode/mimocode.json`, MCP
  root key `mcp`, bridge dispatches `hook mimo-code`.
- **nemoclaw** — NVIDIA NemoClaw, an orchestrator that wraps OpenClaw. Thin
  fork extending `OpenClawAdapter` (id/name/detection only); inherits the
  dual-registration into the wrapped `~/.openclaw/openclaw.json`.
- `OpenClawAdapter` hardened for a correct fork (zero-change for openclaw):
  `this.id` threaded through the server/hook/bridge/parseEvent paths (so a
  nemoclaw install routes to the nemoclaw id), and `detectInstalled` bows out
  when `~/.nemoclaw/` is present so the shared config is never double-targeted.
- Every config path/root-key was source-verified against the upstream repos
  before wiring (no guessed paths).

### Ten host-gap content surfaces closed (7 hosts)

- Now installed where the host natively reads them: **droid**
  commands/skills/subagents (`.factory/{commands,skills,droids}`), **roo-code**
  commands/skills (`.roo/…`), **trae** skills, **codebuff** skills
  (`.agents/skills`), **openclaw** skills (`<workspace>/skills`) → **nemoclaw
  inherits** it, **amp** skills (`~/.config/agents/skills`), **goose** skills.
  Each cell was contract-verified against primary sources before wiring.
- The remaining wall gaps are honest, documented non-gaps (no on-disk surface
  to write): warp commands, trae/openclaw subagents, amp hooks, amp subagents,
  codebuff subagents.

Three new surfaces, a Connector SDK, and a HostCtx unification.

### Statusline (HUD) surface

- Connectors declare a `statusline` function that receives a `StatuslineContext`
  (model, cost, token counters, session metadata) and returns a plain string or
  `{ text; tooltip? }` — rendered as a live status-bar HUD by each host that
  offers the affordance.
- `defineStatusline(fn)` is the typed authoring helper, exported from the root
  AND `/sdk`.
- Install wires the statusline on supporting hosts; `doctor` drift-checks the
  registered value; `explain()` lists it per-host.
- **v1 caveat**: `ctx.context` (`usedTokens`/`maxTokens`/`percent`) is reserved
  for a future AC-usage integration — it is not populated in v1. Use
  `ctx.cost?.totalUsd` or `ctx.model?.displayName` instead.

### Connector SDK (`/sdk` + `/sdk/test` subpaths)

- New `/sdk` subpath export with the full `define*` family:
  `defineConnector`, `defineStatusline`, `defineAction`,
  `defineHook`, `defineCommand`, `defineSkill`, `defineSubagent`,
  `defineMemory`, `defineConfigPatch`, `defineNativeHook`. The root
  export now carries the same full family (previously root-only was
  `defineConnector`).
- **Introspection helpers**: `capabilitiesOf(connector)` returns a
  `SurfaceName[]` of declared surfaces; `hostsSupporting(surface)`
  returns the host list that honors it. `SurfaceName` vocabulary:
  `server | hooks | commands | skills | subagents | memory | statusline |
  configPatch | nativeHooks | actions`.
- **Offline harness** (`/sdk/test`): `explain(connector)` prints a
  per-host surface/skip-warn table (including action rows — all
  skip-warned in v1); `simulate(connector, event, payload)` runs a
  hook or statusline call offline and returns the verdict without a live
  host. Actions are intentionally excluded from `simulate` (they take
  no host payload).
- `toolName(name)` and `style(text, style)` authoring helpers for
  consistent naming and formatting across hosts.

### Per-host `hosts:` override map

- Connectors can now supply per-host overrides under a `hosts` key:
  fine-grained hook handler overrides, a per-host `statusline` variant,
  and per-host `actions.run` overrides. This replaces the need to
  branch inside a single function on `ctx.host`.

### Actions surface — dispatch backbone (`action` verb)

- Connectors declare `actions?: ActionDef[]`. Each entry:
  `{ id: string; description?: string; run: (ctx: HostCtx) => ActionResult | void | Promise<…>; hosts?: per-host run override }`.
  `ActionResult = { message?: string }`.
- `defineAction({ id, run })` is the typed authoring helper.
- Universal CLI verb: `agent-connector action <platform> <actionId>
  --connector <id>` loads the connector and calls `run(ctx)`. Error
  semantics are user-triggered (not fail-silent): unknown action id or a
  thrown error → exit 1 + stderr.
- `actions` is part of the `SurfaceName` introspection vocabulary;
  `explain()` emits action rows (skip-warned on every host in v1 — the
  host affordance emitter, e.g. slash-command or keybinding generation,
  is a later phase). `simulate()` does not cover actions by design.
- **v1 is the dispatch backbone only**: `install` skip-warns on every
  host because no host affordance emitter exists yet. Document and use
  it via the `action` verb directly.

### HostCtx unification

- Hook events now carry `capabilities` (the host's `SurfaceName[]`),
  `scope` (project vs global), and `telemetry` metadata on the context
  object passed to every handler.
- `ctx.telemetry()` accessor returns the current session's
  `TelemetryUsageSummary` synchronously. `TelemetryAccessor` and
  `TelemetryUsageSummary` are exported types (root + `/sdk`).

### Verification

- Native full suite green on all three OSes: Linux (Node 18), Windows
  (Node 24), and macOS (Node 26) — **1727 tests**, `tsc` clean, build green.
  (The macOS run caught and fixed one latent macOS-only test-path bug in the
  zed usage reader fixture; the reader itself was correct.)
- Live install + activation against **real host CLIs** in isolated HOMEs
  (claude-code, codex, opencode, gemini) — each CLI loaded the connector via
  its own `mcp list` handshake; clean uninstall with no leak into real configs.
- Landing + guide pages re-synced to the shipped surface set (statusline /
  actions / the `/sdk` authoring subpath) ahead of release.

## 0.3.1 — 2026-06-14

Marketplace/plugin driver expansion — and the cross-OS hardening that came with
verifying it live on Linux, native Windows, AND macOS.

### Marketplace install — 4 → 10 drivable hosts (3 driver shapes)

- A `MarketplaceDriver` abstraction with three shapes drives each host's own
  plugin flow end-to-end: CATALOG (`claude-code`, `codex`, `droid`), DIRECT
  install-by-path (`antigravity`/`-cli`, `gemini-cli`, `qwen-code`), and the new
  NPM-LOCAL `file://` config-array entry (`opencode`, `kilo`, `kilo-cli`).
- **Live-verified end-to-end** against the real host binaries: claude-code,
  codex, antigravity on Linux + Windows + macOS; opencode (npm-local) on Linux +
  Windows; gemini-cli on Linux. `droid` + `qwen-code` ship the driver with
  mock-CLI tests, pending a live host (auto-promote when the binary is present).
- Left as honest manual-hint (not headless-drivable): cursor (GUI), pi
  (registry-only, no hook layer), vscode-copilot / openclaw / omp (no plugin CLI).

### Cross-OS path-canonicalization fixes (found by the Windows + macOS sweep)

- Hosts canonicalize the path they record differently per OS — none string-equal
  our staging path. **Windows**: codex's `\\?\C:\…` source + npm-local's
  `file:///C:/…` entries. **macOS**: codex's `/private/var/…` realpath for a
  `/var/folders/…` staging dir. Unified fix: `samePath` + the npm probe strip
  the win32 `\\?\` prefix, decode `file://` via `fileURLToPath`, then normalize
  both sides with `realpathSync.native` (symlink + 8.3 + case), lexical
  `resolve()` fallback. The `agy` import manifest is read at both its win32 and
  posix locations; `agy` hooks.json moved to the bundle root.
- `doctor` no longer false-FAILs a marketplace-installed connector (the surfaces
  are delivered via the plugin, not the direct config) — generalized to all
  drivable hosts.

### Gemini CLI marked legacy

- Gemini CLI is sunsetting toward Google Antigravity; the driver is KEPT for
  existing installs but labeled legacy throughout. gemini ≥ 0.41 adds a
  folder-trust prompt `--consent` doesn't cover — the driver degrades to an
  actionable warn (no hang), pointing at the one-time trust or the
  `security.folderTrust.enabled` setting.

## 0.3.0 — 2026-06-14

Everything below was dogfooded and verified in isolated-home installs — and,
for the marketplace drivers, end-to-end against the real host CLIs on both Linux
and native Windows.

### Marketplace install — now drives codex + agy, not just Claude Code

- **`install --method marketplace` drivers for codex and agy/Antigravity.** A new
  `MarketplaceDriver` abstraction (Claude Code refactored onto it, behavior
  unchanged) lets the marketplace method DRIVE each host's own plugin flow
  end-to-end. Drivable hosts: `claude-code`, `codex`, `antigravity`,
  `antigravity-cli`. codex mirrors the catalog flow (`codex plugin marketplace
  add` + `plugin add <id>@agent-connector`, state in `config.toml`); agy is a
  direct install-by-path driver (`agy plugin install <dir>` + `plugin uninstall
  <id>`, fully idempotent). `uninstall --method auto` reverses whichever is
  present; the bidirectional double-install guard and `doctor` cover all three.
  Mechanics confirmed live (codex-cli 0.139.0, agy 1.0.7) and re-verified on
  native Windows.
- **Windows fixes for the codex + agy drivers** (caught by native-Windows E2E):
  codex canonicalizes its config.toml marketplace `source` to the extended-length
  `\\?\C:\…` form — the registration probe now compares paths with a `\\?\`-aware
  `samePath()` instead of exact string equality. agy records its import manifest
  at `~/.gemini/config/import_manifest.json` on Windows vs `…/config/plugins/` on
  POSIX — the probe now reads both, with a plugin-dir fallback.
- **`doctor` no longer false-FAILs a marketplace-installed connector.** A
  marketplace install delivers its surfaces via the host's plugin, not the direct
  config the adapter's `doctor` inspects; doctor now skips the direct checks when
  a connector is marketplace-installed and reports health via per-host marketplace
  checks (generalized from claude-code to codex/agy). Fixes a pre-existing
  false-FAIL that affected Claude Code too.

### Host-native surfaces — closed the adapter gaps

- **kilo-cli** (an OpenCode fork) now wires `commands` (`.kilo/command/`),
  `skills` (`.kilo/skills/`), and `subagents` (`.kilo/agent/`, `mode:subagent`) —
  previously hooks-only.
- **kilo (Kilo Code VS Code ext)** 7.x is rebuilt on the Kilo CLI server: paradigm
  changed `mcp-only → ts-plugin`, adding `hooks` (`.kilo/plugin/`) and `skills`.
- **pi** gains a `commands` surface (prompt templates: `.pi/prompts/`,
  `~/.pi/agent/prompts/`) and a fixed user-scope skills path (`~/.pi/agent/skills/`,
  was the dead `~/.pi/skills/`); allowed-tools render space-delimited.
- **skills surface** wired for `warp`, `kiro`, `zed`, `qwen-code`, `kimi`.
- **agy-plugin** emits `hooks.json` at the bundle ROOT (agy 1.0.7 silently ignores
  `hooks/hooks.json`).
- **npm-plugin** README documents the live-verified local install path
  (`opencode plugin --global file:///<dir>` / `kilo …`).

### Site + SEO

- "Works with 29 agents" wall with 3-state per-surface chips (supported /
  host-has-it-we-don't / host-doesn't-offer-it), drift-guarded; mascot in the
  hero; SEO prerender (200 routes, sitemap, robots, per-route meta, og).

## 0.2.0 — 2026-06-11

The "every surface, every hook, standards-first" release. Everything below was
dogfooded against real migrations (context-mode, oh-my-claudecode) and verified
in isolated-home installs before landing.

### New surfaces

- **`memory` surface — AGENTS.md-first managed guidance blocks.** Declare
  standing guidance once (`memory: [{ content }]`); each host adapter writes it
  as a marker-fenced, hash-stamped managed block into the memory file that host
  actually reads — the standard `AGENTS.md` on the 27 hosts that read it,
  `CLAUDE.md` on Claude Code (which does not read AGENTS.md; an existing
  `@AGENTS.md` import is auto-respected, and an opt-in `agents-import` mode
  manages the bridge line), `GEMINI.md` on Gemini CLI. User edits inside a block
  are detected (hash) and never clobbered (`--force` overrides with a backup);
  uninstall restores files byte-identically; multiple connectors coexist in one
  file. Per-platform `path` override for custom placements (e.g. nested
  monorepo `packages/api/AGENTS.md`).
- **`configPatch` — ownership-tracked host-config key patches (claude-code
  v1).** Reach host-exclusive settings keys (e.g. `statusLine`) declaratively:
  dotted leaf path, fixed *set-if-absent + skip-warn* semantics (never
  overwrites, deletes, or deep-merges), refcounted ownership ledger so
  uninstall removes a key only when this connector created it and the value is
  unchanged, a sensitive-key denylist (`permissions*`, `apiKey*`,
  `env.*TOKEN*`, …), and doctor drift checks. Multi-verified against a survey
  of real MCP servers before building.

### Hooks

- **Normalized hook union 8 → 12**: `PermissionRequest` (allow-grant / deny /
  fall-through-to-dialog), `PostToolUseFailure` (feedback-only),
  `SubagentStart` (context into the subagent), `SubagentStop` (Stop semantics).
  Wired natively on every host with an analog (codex, cursor, vscode-copilot,
  copilot-cli, qwen-code, kimi, openclaw, droid, hermes, goose, …); skip-warned
  where absent.
- **`nativeHooks` passthrough**: wire ANY host hook event the union doesn't
  normalize — `platforms["claude-code"].nativeHooks` covers all 30 current
  Claude Code events (and future ones, with zero agent-connector releases):
  raw payload in, returned JSON out verbatim, fail-open. Collisions with
  normalized events are config errors; unsupported hosts skip-warn.
- **Fix: event-aware deny on Claude Code.** Stop / UserPromptSubmit /
  PostToolUse denies now emit the top-level `{"decision":"block"}` Claude
  honors (previously every deny rendered as `permissionDecision`, which Claude
  ignores outside PreToolUse — this silently broke Stop-blocking persistence
  loops like oh-my-claudecode's ralph).

### Fixes

- `doctor` respects connector-declared `targets` (no more red-flagging hosts a
  connector never targeted) and health checks only assert surfaces the
  connector declares — registry-wide (server entries, hooks files).
- `usage`/`leaderboard` no longer crash on large real-world host histories
  (reader merge used spread-args; now loop-merged — verified against a 50B-token
  log set).
- `./package.json` subpath export; Windows 8.3 short-path import guards.

### Docs & site

- Docs split into two clickable tracks at the route level —
  [/docs/dev](https://agent-connector.ai/docs/dev) (MCP developer) and
  [/docs/user](https://agent-connector.ai/docs/user) (agent-CLI user) — with a
  persona chooser at /docs and 1:1 legacy-URL redirects.
- Quick starts now teach the full lifecycle (install → doctor --probe →
  upgrade → uninstall) and the MCP-standard artifacts.

### Breaking

- None intended. All config additions are optional; existing connectors
  resolve and install unchanged. (The package was renamed to
  `@ken-jo/agent-connector` at 0.1.0; the unscoped `agent-connector` name
  remains as a deprecated redirect.)

## 0.1.0 — 2026-06-10

Initial public release: 29-platform deploy from one `defineConnector()`
(server / hooks / commands / skills / subagents), telemetry serve proxy +
`usage` host readers + three leaderboards, packaging (9 host formats + MCP
Registry `server.json` / `.mcpb`), branded CLIs via `createConnectorCli`.
