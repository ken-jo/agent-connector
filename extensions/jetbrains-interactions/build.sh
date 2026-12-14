#!/bin/sh
set -eu
cd "$(dirname "$0")"
ide="${IDE_HOME:-/Applications/Android Studio.app/Contents}"
jdk="${JDK_HOME:-$ide/jbr/Contents/Home}"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
mkdir -p dist "$out/classes" "$out/agent-connector-preferences/lib"
"$jdk/bin/javac" -proc:none --release 17 -cp "$ide/lib/*" -d "$out/classes" src/ai/agentconnector/*.java
"$jdk/bin/jar" --create --file "$out/agent-connector-preferences/lib/preferences.jar" -C "$out/classes" . -C resources . -C ../.. LICENSE -C ../.. NOTICE
"$jdk/bin/jar" --create --no-manifest --file dist/agent-connector-preferences.zip -C "$out" agent-connector-preferences
