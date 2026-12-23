/**
 * core/data-lock — one config-changing command at a time.
 *
 * Every install reads a host config, changes it and writes it back. Two at
 * once both start from the same text, and the second write drops the first
 * one's entry. The lock is a directory holding one file named after its owner's
 * pid: creating a directory is atomic everywhere, and only one waiter can
 * delete a dead owner's file, so a crash never blocks later installs.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** An owner writes its file right after the directory; longer means it died in between. */
const EMPTY_LOCK_STALE_MS = 10_000;

const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) !== "ESRCH";
  }
}

/** Remove a lock whose owner is gone. Losing a race to another waiter is fine. */
function clearStale(dir: string): void {
  try {
    const owner = readdirSync(dir)[0];
    if (owner === undefined) {
      if (Date.now() - statSync(dir).mtimeMs < EMPTY_LOCK_STALE_MS) return;
    } else {
      const pid = Number.parseInt(owner, 10);
      if (!(pid > 0) || isAlive(pid)) return;
      unlinkSync(join(dir, owner));
    }
    rmdirSync(dir);
  } catch {
    /* released or taken over meanwhile */
  }
}

/** Take the lock, or return null when it is held. Other failures throw. */
function tryLock(dir: string): (() => void) | null {
  const owner = join(dir, `${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    mkdirSync(dir);
    writeFileSync(owner, "", { flag: "wx" });
  } catch (err) {
    // ENOENT: a waiter judged the new, still empty directory stale.
    // EPERM: Windows reports this while a removed directory is still closing.
    if (["EEXIST", "ENOENT"].includes(errorCode(err) ?? "") || (process.platform === "win32" && errorCode(err) === "EPERM")) return null;
    throw err;
  }
  return () => {
    try {
      unlinkSync(owner);
      rmdirSync(dir);
    } catch {
      /* already gone */
    }
  };
}

/**
 * Run `work` while holding the lock under `root`, waiting up to `timeoutMs` for
 * another command to finish. Where the data root cannot be written there is
 * nothing to lock with, and `work` runs and reports that itself.
 */
export async function withDataLock<T>(root: string, work: () => Promise<T>, timeoutMs = 120_000): Promise<T> {
  const dir = join(root, "install.lock");
  const createdRoot = !existsSync(root);
  const deadline = Date.now() + timeoutMs;
  let release: (() => void) | null;
  try {
    mkdirSync(dirname(dir), { recursive: true });
    while (!(release = tryLock(dir))) {
      clearStale(dir);
      if (Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 50));
    }
  } catch {
    return work();
  }
  if (!release) {
    throw new Error(`another agent-connector command is still changing host configs. Wait for it to finish, or delete ${dir} if none is running.`);
  }
  try {
    return await work();
  } finally {
    release();
    if (createdRoot) {
      try {
        rmdirSync(root); // only succeeds when the command left nothing there
      } catch {
        /* in use */
      }
    }
  }
}
