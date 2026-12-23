/** The launcher is shared by every connector, so an older one must not take it over. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ensureHomeBin } from "../../src/core/paths.js";
import { cliEntryOfLauncher, isNewerVersion } from "../../src/core/version.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ac-homebin-"));
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", join(root, "data"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function framework(version: string): string {
  const dir = join(root, version);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@ken-jo/agent-connector", version }));
  writeFileSync(join(dir, "dist", "cli.js"), "");
  return join(dir, "dist", "cli.js").replace(/\\/g, "/");
}
const target = (bin: string) => cliEntryOfLauncher(readFileSync(bin, "utf8"));

it("keeps a newer launcher, and moves forward to a newer or equal one", () => {
  const [old, mid, next] = [framework("0.9.0"), framework("0.10.0"), framework("1.0.0")];
  expect(target(ensureHomeBin(mid))).toBe(mid);
  expect(target(ensureHomeBin(old))).toBe(mid);
  expect(target(ensureHomeBin(next))).toBe(next);
});

it("replaces a newer launcher whose install is gone", () => {
  const [old, mid] = [framework("0.9.0"), framework("0.10.0")];
  ensureHomeBin(mid);
  rmSync(join(root, "0.10.0"), { recursive: true });
  expect(target(ensureHomeBin(old))).toBe(old);
});

it("does not keep a newer launcher that runs from the npx cache", () => {
  const old = framework("0.9.0");
  const cached = framework("_npx/ab/1.0.0");
  writeFileSync(join(root, "_npx/ab/1.0.0/package.json"), JSON.stringify({ name: "@ken-jo/agent-connector", version: "1.0.0" }));
  expect(target(ensureHomeBin(cached))).toBe(cached);
  expect(target(ensureHomeBin(old))).toBe(old);
});

it("orders versions, with a prerelease before its release", () => {
  expect(isNewerVersion("0.10.0", "0.9.9")).toBe(true);
  expect(isNewerVersion("1.0.0", "1.0.0-rc.1")).toBe(true);
  expect(isNewerVersion("1.0.0-rc.2", "1.0.0-rc.10")).toBe(false);
  expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);
  expect(isNewerVersion("junk", "1.0.0")).toBe(false);
});
