// Optional public-only test. The packaged extension never loads this script.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

if (process.env.AC_ENABLE_VSCODE_UI_TEST !== "1") {
  console.error("This opens a real editor. macOS may show a Keychain dialog. Use a disposable OS account and explicitly opt in with AC_ENABLE_VSCODE_UI_TEST=1.");
  process.exit(2);
}
const endpoint = new URL(readFileSync(process.argv[2], "utf8").trim());
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname));
const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url)));
const tool = manifest.contributes.languageModelTools.find(t => t.name === "agentConnector_preference");
const model = "qwen3.8-flash-next-iq3_xxs";
const completion = await fetch(endpoint.href.replace(/\/$/, "") + "/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer local-test" },
  signal: AbortSignal.timeout(45000),
  body: JSON.stringify({
    model, temperature: 0, max_tokens: 512,
    messages: [{ role: "user", content: "Call agentConnector_preference once to ask the user for the public preference question 'Choose an example view'. Use kind select and choices Overview, Usage in that order. No prose." }],
    tools: [{ type: "function", function: { name: tool.name, description: tool.modelDescription, parameters: tool.inputSchema } }],
    tool_choice: "required",
  }),
}).catch(() => null);
assert.ok(completion?.ok, "Local test model unavailable");
const calls = (await completion.json()).choices?.[0]?.message?.tool_calls;
assert.equal(calls?.length, 1);
assert.equal(calls[0].function.name, tool.name);
const args = JSON.parse(calls[0].function.arguments);
assert.equal(args.kind, "select");
assert.ok(/^Choose an example view[.?]?$/i.test(args.message));
assert.deepEqual(args.choices, ["Overview", "Usage"]);
assert.deepEqual(Object.keys(args).sort(), ["choices", "kind", "message"]);
console.log(model, "generated one validated selection call");
const test = spawnSync("sh", ["run-host-test.sh"], {
  stdio: "inherit", env: { ...process.env, AC_TEST_PUBLIC_INPUT: JSON.stringify(args) },
});
process.exitCode = test.status ?? 1;
