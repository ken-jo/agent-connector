/**
 * core/paths — home data-root, stable home binary, and project identity.
 *
 * Operating model (docs/ARCHITECTURE.md §3):
 *   • One home data-root holds the single binary + shared telemetry + state.
 *     Override with AGENT_CONNECTOR_DATA_DIR (the cross-agent shared-DB key).
 *     This relocates FRAMEWORK state only — never platform-native config files.
 *   • The home binary lives at a STABLE path so every host's pointer config
 *     keeps working across updates (no versioned cache dir → no cache-heal bug).
 *   • Per-project data is keyed by a stable project identity (git remote ||
 *     normalized absolute path), hashed — not by code location.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { cliEntryOfLauncher, isNewerVersion, versionOfCliEntry } from "./version.js";

import { assertConnectorId } from "./ids.js";

/** The built-in default framework data-root (`~/.agent-connector`), ignoring
 *  any AGENT_CONNECTOR_DATA_DIR override. */
export function defaultDataRoot(): string {
  return join(homedir(), ".agent-connector");
}

/** Framework data-root: AGENT_CONNECTOR_DATA_DIR || ~/.agent-connector. */
export function dataRoot(): string {
  const override = process.env.AGENT_CONNECTOR_DATA_DIR;
  if (override && override.trim() !== "") return resolve(override);
  return defaultDataRoot();
}

/**
 * True when `root` is a NON-DEFAULT data root — i.e. it differs from the
 * built-in `~/.agent-connector`. Compared after `resolve()` so two spellings of
 * the same dir read as equal. Used at install time to decide whether the
 * telemetry serve-wrap must carry an explicit `--data-dir` flag: a default-root
 * install relies on the (correct) fallback and stays flag-free, but an overridden
 * root must be passed explicitly because some hosts (codex) strip the child env,
 * so the spawned `serve` would otherwise resolve the default root and fail to
 * find the connector record written under the overridden one.
 */
export function isNonDefaultDataRoot(root: string): boolean {
  return resolve(root) !== resolve(defaultDataRoot());
}

export function connectorsDir(): string {
  return join(dataRoot(), "connectors");
}
/**
 * Stable cache root for REMOTE connector sources fetched by `install <source>`
 * (one subdir per `<owner>__<repo>[__<ref>]`). Lives under the data-root — NOT a
 * temp dir — so a fetched connector whose server is a LOCAL stdio command
 * (`node <path-in-the-clone>`) keeps resolving after install across reboots.
 */
export function sourcesDir(): string {
  return join(dataRoot(), "sources");
}
export function connectorDir(id: string): string {
  const root = resolve(connectorsDir());
  const safeId = assertConnectorId(id);
  const dir = resolve(root, safeId);
  const rel = relative(root, dir);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`connector record path escapes ${root}: ${id}`);
  }
  return dir;
}
export function backupsDir(): string {
  return join(dataRoot(), "backups");
}
export function logsDir(): string {
  return join(dataRoot(), "logs");
}

/** Telemetry store path for the selected backend. */
export function telemetryPath(store: "ndjson" | "sqlite" = "ndjson"): string {
  return join(dataRoot(), store === "sqlite" ? "telemetry.db" : "telemetry.ndjson");
}

/** Stable, OS-correct path to the single home binary pointer. */
export function homeBinPath(): string {
  const name = process.platform === "win32" ? "agent-connector.cmd" : "agent-connector";
  return join(dataRoot(), "bin", name);
}

export function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

/**
 * Return the first existing symbolic-link component in `path`, or null when the
 * existing prefix is symlink-free. Stops at the first missing component so new
 * directories/files can still be created normally.
 */
export function firstSymlinkInPath(path: string): string | null {
  const abs = resolve(path);
  const root = parse(abs).root;
  const rest = relative(root, abs);
  if (rest === "") return null;

  let cur = root;
  for (const part of rest.split(sep)) {
    if (part === "") continue;
    cur = join(cur, part);
    try {
      if (lstatSync(cur).isSymbolicLink()) return cur;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      throw err;
    }
  }
  return null;
}

export function assertNoSymlinkInPath(path: string): void {
  const symlink = firstSymlinkInPath(path);
  if (symlink !== null) {
    throw new Error(`${basename(path)} skipped: symbolic link in path (${symlink})`);
  }
}

/**
 * Write a stable launcher at homeBinPath() that execs the real CLI entry.
 * Avoids symlinks (Windows constraint) and versioned paths. Idempotent.
 *
 * Every connector shares this launcher, and each may ship its own release of
 * agent-connector. A launcher that already runs a newer, still present release
 * is kept, so installing an older connector does not downgrade the others.
 * One in the npx cache is not: npm may delete it at any time.
 *
 * @param cliEntry absolute path to the installed cli.js
 * @param nodePath node runtime to exec with (defaults to current process.execPath)
 * @returns the stable launcher path
 */
export function ensureHomeBin(cliEntry: string, nodePath: string = process.execPath): string {
  const binPath = homeBinPath();
  assertNoSymlinkInPath(binPath);
  if (existsSync(binPath)) {
    const current = cliEntryOfLauncher(readFileSync(binPath, "utf8"));
    const installed = current && existsSync(current) ? versionOfCliEntry(current) : null;
    const offered = versionOfCliEntry(cliEntry);
    const disposable = current?.includes("/_npx/") ?? false;
    if (!disposable && installed && offered && isNewerVersion(installed, offered)) return binPath;
  }
  ensureDir(join(dataRoot(), "bin"));
  const node = nodePath.replace(/\\/g, "/");
  const cli = cliEntry.replace(/\\/g, "/");
  if (process.platform === "win32") {
    writeFileSync(binPath, `@echo off\r\n"${node}" "${cli}" %*\r\n`, "utf8");
  } else {
    writeFileSync(binPath, `#!/bin/sh\nexec "${node}" "${cli}" "$@"\n`, "utf8");
    chmodSync(binPath, 0o755);
  }
  return binPath;
}

/** Read remote.origin.url from a project's .git/config without spawning git. */
function gitRemoteUrl(projectDir: string): string | null {
  const cfg = join(projectDir, ".git", "config");
  if (!existsSync(cfg)) return null;
  try {
    const text = readFileSync(cfg, "utf8");
    // Find [remote "origin"] ... url = X
    const lines = text.split(/\r?\n/);
    let inOrigin = false;
    for (const line of lines) {
      const s = line.trim();
      if (s.startsWith("[")) inOrigin = /^\[remote\s+"origin"\]$/.test(s);
      else if (inOrigin) {
        const m = s.match(/^url\s*=\s*(.+)$/);
        if (m && m[1]) return m[1].trim();
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export interface ProjectIdentity {
  /** Hashed stable key used to partition telemetry/state. */
  key: string;
  /** Human-readable label (git remote or directory name). */
  label: string;
  /** Absolute project directory. */
  dir: string;
}

/**
 * Derive a stable project identity. Prefers the git origin URL (stable across
 * clones/locations); falls back to the normalized absolute path.
 */
export function projectIdentity(projectDir: string): ProjectIdentity {
  const dir = resolve(projectDir);
  const remote = gitRemoteUrl(dir);
  const basis = remote ?? dir;
  const key = createHash("sha256").update(basis).digest("hex").slice(0, 16);
  return { key, label: remote ?? basename(dir), dir };
}
