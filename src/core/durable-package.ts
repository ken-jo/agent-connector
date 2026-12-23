/**
 * core/durable-package — keep an `npx <pkg> install` working after npm cleans up.
 *
 * npx runs a package from `<npm cache>/_npx/<hash>/node_modules`, which npm may
 * delete at any time. An install writes absolute paths into host configs (the
 * MCP server, the hook launcher), so those paths must not lead there. The whole
 * tree npx prepared is copied under the data root, and the command is run again
 * from the copy: every path it derives from its own location is then durable.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** Where npx copies live, one directory per package, version and dependency set. */
export function durablePackagesDir(dataRoot: string): string {
  return join(dataRoot, "packages");
}

/**
 * Copy a directory, recreating links instead of following them. `relink` maps
 * an absolute link target. (Not `fs.cpSync`: on Windows it follows junctions,
 * and some Node releases crash in it on paths with non-ASCII characters.)
 */
function copyTree(from: string, to: string, relink: (target: string) => string): void {
  mkdirSync(to, { recursive: true });
  for (const item of readdirSync(from, { withFileTypes: true })) {
    const [source, copy] = [join(from, item.name), join(to, item.name)];
    if (item.isSymbolicLink()) {
      const target = readlinkSync(source);
      symlinkSync(isAbsolute(target) ? relink(target) : target, copy, "junction");
    } else if (item.isDirectory()) copyTree(source, copy, relink);
    else copyFileSync(source, copy);
  }
}

/**
 * The durable counterpart of `entry` (a script started by npx), copying its
 * tree when there is no copy yet. Null when `entry` is not in the npx cache.
 */
export function durableEntry(entry: string | undefined, dataRoot: string): string | null {
  if (!entry || !existsSync(entry)) return null;
  const real = realpathSync(entry);
  const parts = real.split(sep);
  const cache = parts.lastIndexOf("_npx");
  if (cache < 0 || parts[cache + 2] !== "node_modules") return null;
  const tree = parts.slice(0, cache + 2).join(sep);
  const name = parts.slice(cache + 3, cache + (parts[cache + 3]?.startsWith("@") ? 5 : 4));
  const manifest = readFileSync(join(tree, "node_modules", ...name, "package.json"), "utf8");
  const { version } = JSON.parse(manifest) as { version?: string };

  // The lockfile pins every file npx installed; the same version can be rebuilt.
  const lock = ["package-lock.json", join("node_modules", ".package-lock.json")].map((f) => join(tree, f)).find((f) => existsSync(f));
  const build = createHash("sha256").update(lock ? readFileSync(lock) : `${tree}\n${manifest}`).digest("hex").slice(0, 8);
  const safe = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, "-");
  const dest = join(durablePackagesDir(dataRoot), safe(name.join("__").replace("@", "")), `${safe(version ?? "0.0.0")}-${build}`);

  if (!existsSync(dest)) {
    const tmp = `${dest}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      mkdirSync(dirname(dest), { recursive: true });
      copyTree(tree, tmp, (target) => (target.startsWith(tree + sep) ? join(dest, relative(tree, target)) : target));
      renameSync(tmp, dest);
    } catch (err) {
      rmSync(tmp, { recursive: true, force: true });
      if (!existsSync(dest)) throw err; // else: a parallel install made the same copy
    }
  }
  return join(dest, relative(tree, real));
}

/**
 * Run this process's command again from a durable copy when npx started it.
 * Returns the exit code, or null when the command should just continue here.
 */
export function runFromDurableCopy(dataRoot: string): number | null {
  let entry: string | null;
  try {
    entry = durableEntry(process.argv[1], dataRoot);
  } catch (err) {
    process.stderr.write(
      `warning: could not copy this package out of the npx cache (${err instanceof Error ? err.message : String(err)}). ` +
        "The install stops working when npm clears that cache.\n",
    );
    return null;
  }
  if (!entry) return null;
  const child = spawnSync(process.execPath, [...process.execArgv, entry, ...process.argv.slice(2)], { stdio: "inherit" });
  if (child.error) throw child.error;
  return child.status ?? 1;
}
