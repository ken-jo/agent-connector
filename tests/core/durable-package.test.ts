/** `npx <pkg> install` must not leave hosts pointing into npm's disposable cache. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { durableEntry } from "../../src/core/durable-package.js";
import { purgeFrameworkState } from "../../src/core/installer.js";

let root: string;
let data: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ac-사용자-")));
  data = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function cached(version = "1.0.0", lock = "a"): string {
  const tree = join(root, "npm", "_npx", "abc123");
  const pkg = join(tree, "node_modules", "@acme", "db");
  for (const [path, text] of [
    [join(tree, "package-lock.json"), lock],
    [join(pkg, "package.json"), JSON.stringify({ name: "@acme/db", version })],
    [join(pkg, "bin.mjs"), `// ${version}`],
    [join(tree, "node_modules", "dep", "index.js"), "dep"],
  ] as const) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return join(pkg, "bin.mjs");
}

it("copies the package with its dependencies out of the npx cache", () => {
  const entry = durableEntry(cached(), data) as string;
  rmSync(join(root, "npm"), { recursive: true });
  expect(entry.startsWith(join(data, "packages"))).toBe(true);
  expect(readFileSync(entry, "utf8")).toBe("// 1.0.0");
  expect(existsSync(join(entry, "..", "..", "..", "dep", "index.js"))).toBe(true);
});

it("follows the .bin link npx runs, reuses a copy, and separates builds", () => {
  const bin = cached();
  if (process.platform !== "win32") {
    const link = join(root, "npm", "_npx", "abc123", "node_modules", ".bin", "db");
    mkdirSync(dirname(link));
    symlinkSync("../@acme/db/bin.mjs", link);
    expect(durableEntry(link, data)).toBe(durableEntry(bin, data));
  }
  const first = durableEntry(bin, data);
  expect(durableEntry(bin, data)).toBe(first);
  expect(durableEntry(cached("1.0.0", "b"), data)).not.toBe(first);
  expect(durableEntry(cached("1.1.0", "c"), data)).not.toBe(first);
});

it("recreates links instead of following them, from a path with non-ASCII characters", () => {
  const bin = cached();
  const modules = join(root, "npm", "_npx", "abc123", "node_modules");
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(join(modules, "dep"), join(modules, "inner"), "junction");
  symlinkSync(outside, join(modules, "outer"), "junction");
  const copy = join(durableEntry(bin, data) as string, "..", "..", "..");
  rmSync(join(root, "npm"), { recursive: true });
  expect(readFileSync(join(copy, "inner", "index.js"), "utf8")).toBe("dep");
  expect(lstatSync(join(copy, "outer")).isSymbolicLink()).toBe(true);
  expect(realpathSync(join(copy, "outer"))).toBe(outside);
});

it("leaves an ordinary install alone", () => {
  expect(durableEntry(join(root, "node_modules", "x", "bin.mjs"), data)).toBeNull();
  expect(durableEntry(undefined, data)).toBeNull();
  expect(existsSync(data)).toBe(false);
});

it("--purge removes the copies once no connector is left", () => {
  vi.stubEnv("AGENT_CONNECTOR_DATA_DIR", data);
  try {
    durableEntry(cached(), data);
    mkdirSync(join(data, "connectors", "other"), { recursive: true });
    const purge = () => purgeFrameworkState("acme-db", false, { dryRun: false, changes: [], warnings: [] } as never);
    purge();
    expect(existsSync(join(data, "packages"))).toBe(true);
    rmSync(join(data, "connectors", "other"), { recursive: true });
    purge();
    expect(existsSync(join(data, "packages"))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
