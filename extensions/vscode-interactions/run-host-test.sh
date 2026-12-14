#!/bin/sh
set -eu
if [ "${AC_ENABLE_VSCODE_UI_TEST:-}" != "1" ]; then
  echo "This optional test opens a real VS Code window. macOS may show a Keychain dialog even with temporary editor settings. Use a disposable account. Set AC_ENABLE_VSCODE_UI_TEST=1 only to opt in." >&2
  exit 2
fi
cd "$(dirname "$0")"
profile=$(mktemp -d "${TMPDIR:-/tmp}/agent-connector-vscode.XXXXXX")
export AGENT_CONNECTOR_DATA_DIR="$profile/data"
export AC_TEST_NODE="$(command -v node)"
export AC_TEST_CLI="$PWD/../../dist/cli.js"
code --user-data-dir="$profile/user" --extensions-dir="$profile/extensions" \
  --disable-extensions --use-inmemory-secretstorage --skip-welcome --skip-release-notes --disable-telemetry \
  --extensionDevelopmentPath="${AC_EXTENSION_PATH:-$PWD}" --extensionTestsPath="$PWD/host.test.cjs"
# The macOS launcher can return while the development host is still booting.
attempt=0
mode=fixture
if [ -n "${AC_TEST_PUBLIC_INPUT:-}" ]; then mode=model-generated; fi
until grep -q "Agent Connector LM tool invoked and cancelled $mode" "$profile"/user/logs/*/window*/renderer.log 2>/dev/null; do
  attempt=$((attempt + 1))
  if [ "$attempt" -gt 30 ]; then
    echo "VS Code test did not complete. See $profile/user/logs" >&2
    exit 1
  fi
  sleep 1
done
grep -h 'Agent Connector loaded in VS Code' "$profile"/user/logs/*/window*/renderer.log
grep -h 'Agent Connector native QuickPick dismissed' "$profile"/user/logs/*/window*/renderer.log
grep -h 'Agent Connector LM tool invoked and cancelled' "$profile"/user/logs/*/window*/renderer.log
grep -h 'Agent Connector no-form MCP bridge cancelled' "$profile"/user/logs/*/window*/renderer.log
