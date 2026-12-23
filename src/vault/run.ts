/**
 * agent-vault run --env NAME=alias -- program args
 *
 * Starts the command the agent wrote with saved keys in its environment. The
 * command is never parsed, limited or sent to a shell. Keys that the program
 * prints are hidden, because agents read this output.
 */
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { constants } from "node:os";
import { delimiter, join } from "node:path";
import { Transform } from "node:stream";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { dataRoot } from "../core/paths.js";
import { findProgram } from "./programs.js";
import { askSession, openSessions } from "./sessions.js";
import type { RunReply } from "./requests.js";

export const runUsage = "Use agent-vault run [--session <id>] --env NAME=alias [--env NAME=alias] -- <program> [arguments]";
const MAX_SHOWN = 2000;

export function parseRun(argv: string[]) {
  const env: { name: string; alias: string }[] = [];
  let session: string | undefined;
  let i = 0;
  for (; i < argv.length && argv[i] !== "--"; i += 2) {
    const value = argv[i + 1];
    if (argv[i] === "--session" && !session && value && /^session-[0-9a-f]{16}$/.test(value)) session = value;
    else if (argv[i] === "--env" && value) {
      const [, name, alias] = /^([A-Za-z_][A-Za-z0-9_]{0,127})=(.{1,96})$/u.exec(value) ?? [];
      if (!name || !alias?.trim() || env.some(entry => entry.name === name)) return;
      env.push({ name, alias });
    } else return;
  }
  const command = argv.slice(i + 1);
  return argv[i] === "--" && command[0] && env.length && env.length <= 12 ? { env, session, command: command as [string, ...string[]] } : undefined;
}

/** Shown to the user before the first use. Quoted only so that it reads clearly. */
export function showCommand(command: string[]) {
  const text = command.map(arg => /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : "'" + arg + "'").join(" ")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ");
  return text.length > MAX_SHOWN ? text.slice(0, MAX_SHOWN - 1) + "…" : text;
}

/** For the activity log: the program and a plain subcommand. Arguments can be private. */
export function describeCommand(command: string) {
  const [program = "", next = ""] = command.split(" ");
  return "Command · " + program.split(/[\\/]/).pop()!.slice(0, 64) + (/^[a-z][a-z-]{0,23}$/.test(next) ? " " + next : "");
}

/** What the agent types before its own command, whether or not Vault is on PATH. */
export function runPrefix(caller: string, alias: string) {
  const quoted = /^[\p{L}\p{N}_.-]+$/u.test(alias) ? "NAME=" + alias : '"NAME=' + alias.replace(/["\\$`]/g, "\\$&") + '"';
  return launcher + " run --session " + caller + " --env " + quoted + " --";
}
let launcher = "agent-vault";
/** Both packages bundle to dist/cli.js. Name the installed command only when PATH leads to this copy. */
export function useLauncher(bin: string, prefix = "") {
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  if (!existsSync(cli)) return;
  const onPath = (process.env.PATH ?? "").split(delimiter).some(folder => {
    try { return !!folder && realpathSync(join(folder, bin)) === realpathSync(cli); } catch { return false; }
  });
  launcher = (onPath ? bin : 'node "' + cli.replaceAll("\\", "/") + '"') + prefix;
}

/** Hides each secret, also when it is split between two chunks. */
export function hideSecrets(secrets: string[]) {
  const mark = Buffer.from("[hidden by Agent Vault]").toString("latin1");
  // A private key can be printed one line at a time.
  const hidden = [...new Set(secrets.flatMap(secret => [secret, ...secret.split(/\r?\n/).filter(line => line.length >= 16 && !line.startsWith("-----"))]))]
    .filter(Boolean).map(secret => Buffer.from(secret).toString("latin1")).sort((a, b) => b.length - a.length);
  let rest = "";
  const replace = (text: string) => hidden.reduce((value, secret) => value.replaceAll(secret, mark), text);
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let text = replace(rest + chunk.toString("latin1"));
      let keep = 0;
      for (const secret of hidden) {
        for (let n = Math.min(secret.length - 1, text.length); n > keep; n--) {
          if (secret.startsWith(text.slice(-n))) { keep = n; break; }
        }
      }
      rest = keep ? text.slice(-keep) : "";
      text = keep ? text.slice(0, -keep) : text;
      done(null, Buffer.from(text, "latin1"));
    },
    flush(done) { done(null, Buffer.from(rest, "latin1")); },
  });
}

/** npm and other Windows shims are batch files, which only cmd.exe can start. */
export function batchArguments(path: string, args: string[]) {
  const meta = /([()\][%!^"`<>&|;, *?])/g;
  // A shim passes its arguments through cmd.exe a second time.
  const quote = (arg: string) => {
    const quoted = '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
    return quoted.replace(meta, "^$1").replace(meta, "^$1");
  };
  return ["/d", "/s", "/c", '"' + [path.replace(meta, "^$1"), ...args.map(quote)].join(" ") + '"'];
}

async function start(path: string, [name, ...args]: [string, ...string[]], env: NodeJS.ProcessEnv, secrets: string[]) {
  const batch = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(path);
  const stdio: ["inherit", "pipe", "pipe"] = ["inherit", "pipe", "pipe"];
  const child = batch
    ? spawn(process.env.ComSpec ?? "cmd.exe", batchArguments(path, args), { env, stdio, windowsVerbatimArguments: true })
    : spawn(path, args, { env, stdio, argv0: name });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  // Ctrl+C in a terminal already reaches the child.
  const forward = (signal: NodeJS.Signals) => { if (signal !== "SIGINT" || !process.stdin.isTTY) child.kill(signal); };
  for (const signal of signals) process.on(signal, forward);
  try {
    const exit = new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
    });
    const outputs = ([[child.stdout, process.stdout], [child.stderr, process.stderr]] as const).map(([from, to]) => {
      const clean = from.pipe(hideSecrets(secrets));
      clean.pipe(to, { end: false });
      to.on("error", () => child.kill()); // The reader left, as with | head.
      return finished(clean);
    });
    const [code] = await Promise.all([exit, ...outputs]);
    return code;
  } finally { for (const signal of signals) process.off(signal, forward); }
}

export async function runCommand(argv: string[], fail: (message: string, code?: number) => number, vault = join(dataRoot(), "vault")) {
  const input = parseRun(argv);
  if (!input) return fail(runUsage);
  const { env, command } = input;
  const found = findProgram(command[0]);
  if (!found) return fail("Program not found: " + command[0] + ". Shell features need a shell, such as sh -c.", 127);
  const sessions = openSessions(vault).filter(session => !input.session || session.caller === input.session);
  if (!sessions.length) {
    return fail(input.session ? "This agent session has ended. Call vault_search again for the current run prefix."
      : "No agent session has Vault open. Connect the agent-vault MCP server first.", 1);
  }
  if (sessions.length > 1) return fail("Several agent sessions have Vault open. Use the run prefix from vault_search, which names the session.", 1);
  const waiting = setTimeout(() => {
    process.stderr.write("agent-vault: Waiting for the user to answer in the local Vault window, for up to 5 minutes.\n");
  }, 700);
  let reply: RunReply;
  try { reply = await askSession(sessions[0]!, { ...found, aliases: env.map(entry => entry.alias), command: showCommand(command) }); }
  catch { return fail("The agent session closed before it answered. Call vault_search and try again.", 1); }
  finally { clearTimeout(waiting); }
  if ("error" in reply) return fail(reply.error, 1);
  const { secrets } = reply;
  const values = Object.fromEntries(env.map(({ name }, i) => [name, secrets[i]!]));
  try { return await start(found.path, command, { ...process.env, ...values }, secrets); }
  catch { return fail("Could not start " + found.path + ".", 126); }
}
