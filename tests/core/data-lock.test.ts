/** Separate installs share host config files, so they take turns. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { withDataLock } from "../../src/core/data-lock.js";

let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "ac-lock-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("runs one holder at a time and releases afterwards, also on failure", async () => {
  let active = 0;
  let most = 0;
  const work = () => withDataLock(root, async () => {
    most = Math.max(most, ++active);
    await new Promise((r) => setTimeout(r, 15));
    active--;
  });
  await expect(withDataLock(root, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  await Promise.all([work(), work(), work(), work()]);
  expect(most).toBe(1);
  expect(existsSync(join(root, "install.lock"))).toBe(false);
});

it("takes over from a process that died", async () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  mkdirSync(join(root, "install.lock"));
  writeFileSync(join(root, "install.lock", `${dead}-00`), "");
  expect(await withDataLock(root, async () => "ok", 1000)).toBe("ok");
});

it("gives up with the lock's path when a live process keeps it", async () => {
  mkdirSync(join(root, "install.lock"));
  writeFileSync(join(root, "install.lock", `${process.pid}-00`), "");
  await expect(withDataLock(root, async () => "ok", 120)).rejects.toThrow(/install\.lock/);
});
