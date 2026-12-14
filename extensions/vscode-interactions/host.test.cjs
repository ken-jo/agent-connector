const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const vscode = require("vscode");
const { setTimeout: sleep } = require("node:timers/promises");

exports.run = async () => {
  const extension = vscode.extensions.getExtension("ken-jo.agent-connector-interactions");
  assert.ok(extension);
  await extension.activate();
  assert.ok(extension.isActive);
  const commands = await vscode.commands.getCommands();
  for (const entry of extension.packageJSON.contributes.commands) assert.ok(commands.includes(entry.command));
  console.log("Agent Connector loaded in VS Code", vscode.version, "with eight commands");
  assert.equal(await vscode.commands.executeCommand("agentConnector.managerStart"), "active");
  const child = spawn(process.env.AC_TEST_NODE, [process.env.AC_TEST_CLI, "manager-mcp"], {
    env: { ...process.env, HOME: process.env.AGENT_CONNECTOR_DATA_DIR, USERPROFILE: process.env.AGENT_CONNECTOR_DATA_DIR },
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const rpc = (id, method, params) => child.stdin.write(JSON.stringify({ id, method, params, jsonrpc: "2.0" }) + "\n");
    const receive = async () => {
      const frame = await Promise.race([replies.next(), sleep(7000).then(() => { throw Error("MCP timeout"); })]);
      assert.ok(frame.value);
      return JSON.parse(frame.value).result;
    };
    rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "no-forms-smoke", version: "1" } });
    assert.ok((await receive()).capabilities);
    rpc(2, "tools/call", { name: "manager_usage", arguments: { interactive: true } });
    await sleep(750);
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    const response = await receive();
    assert.deepEqual(JSON.parse(response.content[0].text), { status: "cancelled" });
    console.log("Agent Connector no-form MCP bridge cancelled");
  } finally {
    child.stdin.end();
    child.kill();
    await vscode.commands.executeCommand("agentConnector.managerStop");
  }
  const selection = vscode.commands.executeCommand("agentConnector.select");
  await sleep(750);
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  const result = await Promise.race([selection, sleep(4000).then(() => ({ status: "timeout" }))]);
  assert.equal(result.status, "cancelled");
  console.log("Agent Connector native QuickPick dismissed");
  for (const entry of extension.packageJSON.contributes.languageModelTools) {
    assert.ok(vscode.lm.tools.some(t => t.name === entry.name), "Missing " + entry.name);
  }
  const live = process.env.AC_TEST_PUBLIC_INPUT;
  const tool = vscode.lm.invokeTool("agentConnector_preference", {
    input: live ? JSON.parse(live) : { kind: "select", message: "Choose an example view", choices: ["Overview", "Usage"] },
    toolInvocationToken: undefined,
  });
  await sleep(750);
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  const outcome = await Promise.race([tool, sleep(4000).then(() => { throw Error("Tool timed out"); })]);
  assert.equal(JSON.parse(outcome.content[0].value).status, "cancelled");
  console.log("Agent Connector LM tool invoked and cancelled", live ? "model-generated" : "fixture");
};
