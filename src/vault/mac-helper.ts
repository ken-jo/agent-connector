import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

// The two distributions ship the same sources next to their root JS chunks.
// Do not load executable code from the working directory or the Vault index.
const sources = new URL("./native/", import.meta.url);
const app = "Agent Vault.app";
const binary = join(app, "Contents", "MacOS", "Agent Vault");
const flags = ["-arch", process.arch === "arm64" ? "arm64" : "x86_64", "-mmacosx-version-min=11.0",
  "-Os", "-Wall", "-Werror", "-fobjc-arc", "-fblocks", "-framework", "Foundation", "-framework", "LocalAuthentication"];
const sign = ["--force", "--sign", "-", "--identifier", "ai.agent-connector.vault.auth", "--options", "runtime"];

class MissingTools extends Error {}

async function run(tool: string, args: string[], signal: AbortSignal, cwd: string) {
  // No inherited compiler paths, flags, credentials, or output on MCP stdio.
  await promisify(execFile)("/usr/bin/" + tool, args, {
    cwd, signal, timeout: 30_000, maxBuffer: 256 * 1024,
    env: { PATH: "/usr/bin:/bin", HOME: homedir(), TMPDIR: cwd },
  });
}

async function owned(path: string, directory: boolean) {
  const info = await lstat(path);
  if (info.uid !== process.getuid?.() || (info.mode & 0o022) ||
      !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1)) {
    throw new Error("Invalid Vault helper cache");
  }
}

async function verify(dir: string, signal: AbortSignal) {
  for (const path of [dir, join(dir, app), join(dir, app, "Contents"), join(dir, app, "Contents/MacOS"),
    join(dir, app, "Contents/_CodeSignature")]) await owned(path, true);
  for (const path of [binary, join(app, "Contents/Info.plist"), join(app, "Contents/_CodeSignature/CodeResources"), "digest"]) {
    await owned(join(dir, path), false);
  }
  const exe = join(dir, binary);
  if (createHash("sha256").update(await readFile(exe)).digest("hex") !== await readFile(join(dir, "digest"), "utf8")) {
    throw new Error("Changed Vault helper");
  }
  await run("codesign", ["--verify", "--strict", join(dir, app)], signal, dir);
  return exe;
}

async function prepare(signal: AbortSignal) {
  const source = await readFile(new URL("agent-vault-auth.m", sources));
  const plist = await readFile(new URL("Info.plist", sources));
  const key = createHash("sha256").update(JSON.stringify([flags, sign])).update(source).update(plist).digest("hex");
  const base = join(homedir(), "Library", "Caches", "ai.agent-connector.vault.auth");
  await mkdir(base, { recursive: true, mode: 0o700 });
  await owned(base, true);
  const target = join(base, key);
  try {
    await lstat(target);
    return await verify(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  // xcode-select -p checks for a toolchain without triggering the installer.
  try { await run("xcode-select", ["-p"], signal, base); }
  catch { throw new MissingTools(); }

  const tmp = await mkdtemp(join(base, ".build-"));
  try {
    const contents = join(tmp, app, "Contents");
    await mkdir(join(contents, "MacOS"), { recursive: true, mode: 0o700 });
    await writeFile(join(contents, "Info.plist"), plist, { mode: 0o600 });
    await writeFile(join(tmp, "auth.m"), source, { mode: 0o600 });
    await run("clang", [...flags, "auth.m", "-o", binary], signal, tmp);
    await run("codesign", [...sign, app], signal, tmp);
    await writeFile(join(tmp, "digest"), createHash("sha256").update(await readFile(join(tmp, binary))).digest("hex"), { mode: 0o600 });
    await rm(join(tmp, "auth.m"));
    await verify(tmp, signal);
    signal.throwIfAborted();
    // Concurrent hosts can finish in either order. Only publish a complete
    // directory, and validate the winner before running anything.
    try { await rename(tmp, target); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    return await verify(target, signal);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function macHelper(signal: AbortSignal) {
  try { return { executable: await prepare(signal) }; }
  catch (error) {
    return { error: error instanceof MissingTools ? "tools-required" as const : "build-failed" as const };
  }
}
