# Local model verification

Build with `npm run build`. Set `AC_MODEL_BASE_URL` to the OpenAI-compatible
endpoint including `/v1`. For authentication, set `AC_MODEL_KEY_FILE` to a
private file containing the API key or supply `AC_MODEL_API_KEY` via the environment.
Run `npm run verify:local-model`. The default model is
`qwen3.8-flash-next-iq3_xxs`. Set `AC_MODEL_ID` to override it.

The default run covers only fixture-backed hosts on the [featured list](../site/src/featured-hosts.ts). To select targets, run
`npm run verify:local-model -- cursor zed pi`. It installs synthetic fixtures
in a temporary home, runs doctor and checks removal after each turn. For
24 hosts the client reads the installed settings, requests a model tool call
and compares the final answer with a server-side echo marker. Android Studio
uses a simulated profile and loopback HTTP. The other 23 use stdio.

Pi and JetBrains Copilot use a random instruction in the installed skill
instead of automatic MCP registration. JetBrains uses project scope.
Set `AC_PI_BIN` to an absolute Pi executable path to also run the skill
through Pi itself. Only this optional lane reports `nativeApp: true`.
The relay keeps the API key out of Pi. Only synthetic test data should be
used. The other lanes verify adapter output through a test client and do
not prove live host execution.

# verify-host — the MANUAL live-smoke harness

`scripts/verify-host.mjs` drives a host's **real, authed CLI** against a generated
`agent-connector` connector in an **isolated, auth-preserving** sandbox HOME and
asserts that the host actually accepts, loads, fires, honors, and cleanly removes
what we install. It is the live complement to the binary-free CI test
`tests/integration/install-roundtrip.test.ts` (which proves config placement +
removal for all 48 adapters headlessly, in-process).

> **This harness is MANUAL, not CI.** Most lanes need a real authed host CLI on
> the box (and, for runtime lanes, a model turn). A missing binary or missing
> auth is a **SKIP**, never a failure. Do **not** wire any of this into
> `.github/workflows/`. The CI complement is `install-roundtrip.test.ts`.

## Two layers

### 1. Default roundtrip (CI-safe, no `--verb`)

```
node scripts/verify-host.mjs <host-id> [--scope user|project] [--keep] [--install]
node scripts/verify-host.mjs --all     [--scope user|project] [--keep] [--install]
```

Climbs as far as the host's binary + auth allow: **install-roundtrip → live-accept
→ live-runtime**, then asserts uninstall leaves zero residue. Exit 1 only on a real
placement miss or residue (an `OUR`-code bug). Everything else is a skip → exit 0.
Requires the dev fixture connector `.acverify/agent-connector.config.mjs` (untracked,
like `.omg/`).

### 2. Deep-verb live-smoke lanes (`--verb` / `--all-verbs`)

```
node scripts/verify-host.mjs <host-id> --verb <verb> [--scope ...] [--keep]
node scripts/verify-host.mjs <host-id> --all-verbs   [--scope ...] [--keep]
```

Each lane codifies a recipe that a verification workflow **live-verified** on a real
authed CLI. The harness generates a verb-specific connector into the repo-tree
`.acverify/` dir (so its `import "@ken-jo/agent-connector"` resolves via the repo
self-link), builds the auth-preserving sandbox, drives the host, and asserts a real
signal. JSON results stream on stdout; a human summary on stderr.

Lane result statuses:

| result | meaning |
|---|---|
| `pass` | the live assertion held (the host did the thing) |
| `skip` | binary/auth absent, or a turn timed out — never a failure |
| `ceiling` | a rung was driven (placement / dispatcher-render) but the host's final render needs an interactive TUI we cannot drive headless |
| `unsupported` | the host has no field/path for this behavior (honest, by design) |
| `bug` | the host supports the protocol but our adapter writes bytes it does not honor (recorded, not passed) |
| `fail` | the live assertion did **not** hold → exit 1 |

## Prerequisites for the deep-verb lanes

- A **built** `dist/cli.js` (`npm run build`).
- The committed MCP fixture `scripts/verify-mcp-echo-server.mjs` (a zero-dep
  JSON-RPC stdio server exposing one `ac_echo` tool; logs handshake + tool calls
  so a lane can assert load/call/telemetry). It is committed; nothing to do.
- A **real authed** host CLI for the host you target:
  - `copilot-cli` — `~/.copilot/config.json` with `loggedInUsers`/`copilotTokens`.
    The sandbox copies it, resets our mcp+hooks surfaces, **scrubs** the absolute
    real-HOME paths in `installedPlugins[].cache_path`/`source.path`, empties
    `installedPlugins`, and removes `session-store.db` (the escape guard).
  - `claude-code` — `~/.claude/.credentials.json` + `~/.claude.json`. The sandbox
    copies the credentials and writes an onboarding-stamped `.claude.json` (and
    pre-approves the sandboxed project so a project-scope MCP is not "Pending").
  - `opencode` — no auth needed; advances offline with the bundled zero-auth model
    `opencode/big-pickle`.
  - `antigravity-cli` (`agy`) — **authed-runtime** (no offline model): a turn needs
    the real Google OAuth token. The sandbox copies `~/.gemini/oauth_creds.json`
    (+ `google_accounts.json`/`installation_id`/`settings.json`/`state.json`/
    `trustedFolders.json`) and `~/.gemini/antigravity-cli/antigravity-oauth-token`
    (+ `installation_id`/`settings.json`/`keybindings.json`), and starts with an
    **empty** `~/.gemini/config` so our `mcp_config.json` + `hooks.json` are written
    fresh. A turn runs `agy --dangerously-skip-permissions --model 'Gemini 3.5 Flash
    (Low)' -p <prompt>`; the dual oracle is our `events.log` + the host's own
    `~/.gemini/antigravity-cli/cli.log` (`jsonhook__hooks_<Event>_0_0`).
  - `codex` (`codex`) — **authed-runtime** (no offline model): a turn needs the real
    `~/.codex/auth.json`. The sandbox copies it into the isolated `CODEX_HOME`
    (`$CODEX_HOME=<sandbox>/.codex`) and leaves the rest of the config tree empty so
    our `config.toml` + `hooks.json` are written fresh. A turn runs `codex exec --cd
    <proj> --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check
    **--dangerously-bypass-hook-trust** <prompt>`. The **bypass-hook-trust flag is
    mandatory**: codex requires *persisted hook trust*, and without the flag the same
    turn fires **zero** hooks **silently** (no `events.log`). With it, all 5 events
    fire — the dual oracle is our `events.log` + codex's own `hook: <Event>` exec-stdout
    lines. MCP/telemetry use an **env-pinned** connector: codex strips the environment
    of MCP-server children, so `AGENT_CONNECTOR_DATA_DIR`/`AC_MCP_LOG`/`AC_TOOL_MARK_DIR`
    are pinned into the `[mcp_servers.<id>.env]` TOML table (which codex DOES pass) so
    the serve-wrap child finds the overridden data-root instead of dying "not registered".

The real HOME is **never written**. Sandbox prep only ever reads from it.

## Codified lane matrix (live-verified)

`V` = verified (real lane) · `CB` = ceiling-blocked (driven rung + honest ceiling) ·
`U` = host-unsupported · `BUG` = host-supported-but-adapter-broken.

| verb | copilot-cli | claude-code | opencode | antigravity-cli | codex |
|---|---|---|---|---|---|
| mcp-install | V | V (project) | V | V | V |
| mcp-tool-load | V | V | V | V | V⁹ |
| mcp-tool-call | V | V | V | V | V⁹ |
| telemetry | V | V | V | V | V⁹ |
| hook-fire | (roundtrip lane) | — | V | V | V¹⁰ |
| per-event-fire | V | V | V | V⁵ | V¹⁰ |
| hook-reply-deny | V¹ | V | V | V | V¹⁰ |
| hook-reply-context | **U** | V | V | **CB**⁶ | V¹¹ |
| content-command | — | V | V | — | **CB**¹² |
| content-skill | — | V | **CB**² | **CB**⁷ | V¹³ |
| content-subagent | — | V | V³ | **U**⁸ | **CB**¹² |
| content-memory | — | V | — | (in content-skill⁷) | — |
| content-statusline | — | **CB**⁴ | — | — | — |
| update | V | V | V | V | V |
| doctor | V | V | V | V | V¹⁴ |
| uninstall-residue | V | V | V | V | V |
| idempotency | V | V | V | V | V |
| coexistence | V | V | V | V | V |

Honest ceilings / non-gaps recorded by the lanes:

1. **copilot-cli `hook-reply-deny`** — the original spec marked this ceiling-blocked
   (two adapter bugs: deny nested under `hookSpecificOutput`, and snake_case
   `parseEvent`). Both are **fixed on the `fix/copilot-cli-reply-and-pretooluse-input`
   branch** (flat top-level `permissionDecision` + camelCase `toolName`/`toolArgs`),
   so the lane is now **V** and the runner asserts the tool is BLOCKED.
2. **opencode `content-skill`** — opencode has no headless `skill list/run` verb;
   the lane verifies placement (and doctor/residue via the lifecycle lanes), and
   records in-session model self-invocation as the un-driveable-offline ceiling.
3. **opencode `content-subagent`** — pass = `opencode agent list` shows the subagent
   **and** `--agent <name>` emits no "not found / falling back" warning. A
   subagent-mode system-prompt marker on a direct primary run is not reliable
   (documented ceiling inside the recipe).
4. **claude-code `content-statusline`** — placement + dispatcher-render are driven;
   the host actually rendering the line needs an interactive TUI (`claude -p` never
   refreshes the status line), so host-render is a documented TUI-only ceiling.
5. **antigravity-cli `per-event-fire`** — `agy -p` (print mode) fires **PreToolUse**
   (toolName `run_command`) + **PostToolUse** (the adapter sends no tool fields on
   PostToolUse → `toolName ""`) + **Stop**. `SessionStart` is **not** fireable under
   print mode (it only fires on an interactive session start) and `UserPromptSubmit`
   is host-unsupported (install warn-skips it) — both are honest carve-outs the lane
   records, not failures. Live-verified on `agy 1.0.9`/`1.0.10`; the dual oracle is
   our `events.log` + the host's own `cli.log` `jsonhook__hooks_<Event>_0_0` lines.
6. **antigravity-cli `hook-reply-context`** — the reply-**render** rung is driven via
   direct home-bin dispatch (the adapter emits `{"additionalContext":"…ZX9…"}` for a
   SessionStart context reply). The host's **consumption** is the ceiling: SessionStart
   never fires under `agy -p`, so headless activation is not observable (interactive
   session start only).
7. **antigravity-cli `content-skill`** — covers the markdown content surfaces:
   placement is verified (skill → `~/.gemini/antigravity-cli/skills/<n>/SKILL.md`,
   workflow → `~/.gemini/antigravity/global_workflows/<n>.md`, memory →
   `~/.gemini/AGENTS.md` managed block). Headless `agy -p` **activation** of a
   workflow/skill is model-discretion (non-deterministic offline) — the ceiling.
8. **antigravity-cli `content-subagent`** — host-unsupported: antigravity-cli has no
   subagent surface; install warn-skips ("subagents not supported on antigravity-cli").
9. **codex `mcp-tool-load`/`mcp-tool-call`/`telemetry`** — codex **strips the
   environment of MCP-server children**, so the `agent-connector serve` wrapper would
   resolve the DEFAULT data-root and die "Connector … is not registered" (telemetry
   empty, tool never loads). The codex connector therefore **pins**
   `AGENT_CONNECTOR_DATA_DIR`/`AC_MCP_LOG`/`AC_TOOL_MARK_DIR` into the
   `[mcp_servers.<id>.env]` TOML table (which codex passes), after which the full
   handshake + tool call + `scope:'call'` telemetry row all record. Oracle:
   `mcp-server.log` `recv:"tools/list"`/`recv:"tools/call"` + `telemetry.ndjson`.
10. **codex `per-event-fire`/`hook-fire`/`hook-reply-deny`** — one `codex exec
    --dangerously-bypass-hook-trust` shell-tool turn fires **all 5** events
    (SessionStart, UserPromptSubmit, PreToolUse(Bash), PostToolUse(Bash), Stop). The
    **bypass-hook-trust flag is mandatory**: without it codex fires **zero** hooks
    **silently** (it requires persisted hook trust) — this corrects the stale notes
    claiming "only Stop fires" / "exec doesn't fire Pre/PostToolUse". `hook-reply-deny`
    asserts codex HONORED the deny (`hook: PreToolUse Blocked` + our exact reason
    `AC_DENY_MARKER_blocked`; the command never ran). Dual oracle: our `events.log` +
    codex's own `hook: <Event>` exec-stdout lines.
11. **codex `hook-reply-context`** — deterministic oracle: a `role:"developer"` message
    item carrying the token exists in a `$CODEX_HOME/sessions/.../rollout-*.jsonl`
    (codex injected the SessionStart `additionalContext` as a developer message). The
    model echo is a bonus signal only (non-deterministic), so the rollout item is the
    assertion.
12. **codex `content-command`/`content-subagent`** — placement is verified
    (`~/.codex/prompts/ac-echo.md` with the sentinel; `~/.codex/agents/ac-subagent.toml`
    with `developer_instructions`), but codex exposes **no headless prompt-run /
    agent-run verb**, so in-session activation (`/ac-echo`, the subagent) is TUI-only —
    the honest ceiling.
13. **codex `content-skill`** — `V`: the skill loads from `~/.agents/skills/ac-skill/
    SKILL.md` (user scope) and `codex debug prompt-input` lists it in the
    `<skills_instructions>` block — a deterministic load oracle (not a model turn).
14. **codex `doctor`** — the AC-CLI `doctor` "all checks passed" is the assertion;
    `codex doctor --summary` is a host-side cross-check (its `✓ config` + `✓ mcp`
    marker pair, **not** exit 0, since `codex doctor` exits 1 on the sandbox auth check).

**copilot-cli `hook-reply-context`** is **host-unsupported**: copilot 1.0.63 has no
`additionalContext` injection field (only a full `modifiedPrompt` rewrite, which
`HookResponse` does not expose). The lane records this honestly without a host run.

**antigravity-cli is an authed-runtime lane**, not a bundled-offline-model lane:
unlike `opencode` (zero-auth model) the deep-verb lanes require the real Google OAuth
token copied into the sandbox. There is **no** reproducible network-install entry for
`agy` (it ships through the Antigravity app installer, not npm or a pinned vendor URL),
so it is not in `HOST_INSTALL`; the lane is exercised only where `agy` is already
present and authed on the box. A missing/unauthed `agy` is a **SKIP**, never a failure.

**codex is also an authed-runtime lane**: a turn needs the real `~/.codex/auth.json`
copied into the sandbox `CODEX_HOME`, and every hook lane **requires
`--dangerously-bypass-hook-trust`** (codex requires persisted hook trust — without the
flag hooks fire zero, silently). A missing/unauthed `codex` is a **SKIP**, never a
failure. Live-verified on `codex-cli 0.141.0` (local + my-mac, `auth_mode=Chatgpt`).

## Examples

```bash
npm run build                                   # dist/cli.js must exist

# one lane:
node scripts/verify-host.mjs copilot-cli     --verb mcp-tool-call
node scripts/verify-host.mjs claude-code      --verb hook-reply-deny
node scripts/verify-host.mjs opencode         --verb hook-fire
node scripts/verify-host.mjs antigravity-cli  --verb per-event-fire
node scripts/verify-host.mjs codex            --verb per-event-fire

# every codified lane for a host:
node scripts/verify-host.mjs claude-code --all-verbs
```

The `verify:host` package script passes args through, so the npm equivalents are:

```bash
npm run verify:host -- copilot-cli --verb mcp-tool-call
npm run verify:host -- claude-code --all-verbs
```

## Honest ceiling — what this harness can and cannot reach

It reaches exactly the verbs codified above for `copilot-cli`, `claude-code`,
`opencode`, and `antigravity-cli` (the four hosts a verification workflow
live-confirmed). Other hosts have no deep-verb recipe yet and report `no-lane` for
`--verb` — they remain covered for placement by `install-roundtrip.test.ts`. Adding a
host means adding a runner + a `HOST_VERBS` entry grounded in a real live run (never a
guessed recipe).

## Mock model provider lane (no API key)

Most hosts can be pointed at a custom OpenAI-compatible (or Anthropic / Gemini)
endpoint. `scripts/verify-mock-model-provider.py` is a stdlib-only HTTP server that
plays a scripted model: on the first turn it calls the connector's MCP tool
(`acme_query`), then answers `done`. Paired with the committed probe connector
(`scripts/verify-probe-connector.config.mjs` + `scripts/verify-probe-mcp-server.mjs`,
which append `tools/call …` and `hook <Event> …` lines to `$ACME_PROBE_LOG`), one
headless run per host proves the whole chain **host → our MCP entry → our server
→ our hooks** with no provider account. This is the lane behind every
`VERIFIED_E2E` row dated 2026-09-07 in `docs/host-verification-results.csv`.

```
H=$(mktemp -d)                                  # fresh HOME per host
export ACME_PROBE_LOG=$H/probe.log
HOME=$H node dist/cli.js install --connector scripts/verify-probe-connector.config.mjs \
  --targets <host-id> --scope user
MOCK_PORT=8765 python3 scripts/verify-mock-model-provider.py &   # logs one line per request
# point the host at http://127.0.0.1:8765 (recipes below), run one headless turn, then:
cat $H/probe.log      # expect: tools/call acme_query … plus hook <Event> host=<id> lines
```

Per-host recipes that passed (fresh `HOME=$H`, prompt "Query the acme db for select 1 then say done."):

| host | point at the mock | headless turn | note |
|---|---|---|---|
| open-interpreter | `config.toml`: `model_provider="mock"`, `[model_providers.mock] base_url wire_api="chat" env_key="MOCK_LLM_KEY"`, `approvals="never"` and `default_tools_approval_mode = "approve"` under `[mcp_servers.acme-db]` | `interpreter exec --dangerously-bypass-hook-trust --skip-git-repo-check "<prompt>" < /dev/null` | `INTERPRETER_HOME=$H/.openinterpreter` |
| grok-build | `~/.grok/config.toml`: `[models] default="mock"` + `[model.mock] model base_url api_key api_backend="chat_completions"` | `grok -p "<prompt>" -m mock --yolo --output-format json` | MCP tools sit behind `search_tool`/`use_tool`: `MOCK_CALL='{"name":"use_tool","arguments":{"tool_name":"acme-db__acme_query","tool_input":{"sql":"select 1"}}}'` |
| hermes | `config.yaml`: `model: {provider: custom, base_url, api_key, default: mock-model}` | `hermes -z "<prompt>" --yolo --accept-hooks` | deferred tools: `MOCK_CALL='{"name":"tool_call","arguments":{"name":"mcp__acme_db__acme_query","arguments":{"sql":"select 1"}}}'`; `HERMES_HOME=$H/.hermes` |
| omp / pi family | `models.json`: `providers.mock {baseUrl, api:"openai-completions", apiKey, models:[{id}]}` | `omp -p "<prompt>" --model mock/mock-model --approval-mode yolo` | `OMP_CODING_AGENT_DIR=$H/.omp/agent` |
| kilo-cli / mimo-code (opencode family) | `<app>.json(c)`: `provider.mock {npm:"@ai-sdk/openai-compatible", options:{baseURL, apiKey}, models:{"mock-model":{}}}` | `kilo run -m mock/mock-model "<prompt>"` | `XDG_CONFIG_HOME=$H/.config` |
| qwen-code | env `OPENAI_BASE_URL OPENAI_API_KEY OPENAI_MODEL` | `qwen -y "<prompt>"` | deferred tools: `MOCK_CALLS='[{"name":"tool_search","arguments":{"query":"acme"}}]'` |
| gemini-cli | env `GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8765 GEMINI_API_KEY GEMINI_CLI_TRUST_WORKSPACE=true` | `gemini -y -m mock-model -p "<prompt>"` | Gemini wire |
| kimi | `config.toml` (top-level keys BEFORE the `[[hooks]]` tables): `default_model="mock"`, `[providers.mock] type="openai" base_url api_key`, `[models.mock] provider model protocol="openai" max_context_size` | `kimi -p "<prompt>"` | `-p` cannot combine with `--yolo` |
| crush | `crush.json`: `providers.mock {type:"openai", base_url, api_key, models:[…]}`, `models.large/small` | `crush run -q "<prompt>"` | |
| continue | `config.yaml`: `models: [{provider: openai, model, apiBase, apiKey, roles:[chat,edit,apply]}]` | `cn -p --auto --config $H/.continue/config.yaml "<prompt>"` | hooks did not fire in `-p` mode |
| grok-cli (community) | flags | `grok -p "<prompt>" -u http://127.0.0.1:8765/v1 -k dummy -m mock-model` | |
| openclaw | `openclaw.json`: `models.providers.mock {baseUrl, api:"openai-completions", apiKey, models:[…]}`, `agents.defaults.model.primary="mock/mock-model"` | `openclaw agent --local -m "<prompt>" --json` | |
| mistral-vibe | `config.toml` (top): `active_model="mock"`, `[[providers]] name api_base api_key_env_var backend="generic"`, `[[models]] name provider alias` | `vibe -p "<prompt>" --yolo --output text` | mcp-only host |
| goose | `config.yaml`: `GOOSE_PROVIDER: openai`, `GOOSE_MODEL: mock-model`, `OPENAI_HOST: http://127.0.0.1:8765`, `GOOSE_MODE: auto` | `goose run -q --no-session -t "<prompt>"` | `OPENAI_API_KEY=dummy` |
| codebuddy | env `CODEBUDDY_BASE_URL=http://127.0.0.1:8765 CODEBUDDY_API_KEY CODEBUDDY_MODEL` | `codebuddy -p -y "<prompt>"` | deferred tools: `MOCK_CALLS='[{"name":"WaitForMcpServers","arguments":{}},{"name":"ToolSearch","arguments":{"queries":["acme"]}},{"name":"DeferExecuteTool","arguments":{"toolName":"mcp__acme-db__acme_query","params":{"sql":"select 1"}}}]' MOCK_TARGET=zzz` |
| cline (CLI) | `mkdir $H/.cline` BEFORE install (the adapter mirrors the entry into `~/.cline/data/settings/cline_mcp_settings.json` only when ~/.cline exists); `cline auth openai -k dummy -m mock-model -b http://127.0.0.1:8765/v1 --config $H/.cline` | `cline -y --config $H/.cline "<prompt>"` | needs `MOCK_FINAL='{"name":"submit_and_exit","arguments":{"summary":"<10+ chars>","verified":true}}'` or the CLI loops until timeout |

Hosts that did **not** reach a model turn this way stay at their previous tier with the
reason recorded in the CSV: junie (blocks on a macOS Keychain check; honors Java
`user.home`, not `$HOME`), pi (no MCP surface to drive), openhands (its PyPI packages
ship no CLI entrypoint), and the proprietary-backend CLIs (amp, cursor, droid,
amazon-q) that have no custom-endpoint setting and need a real login.
