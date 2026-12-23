import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProgram, matchesProgram, validPrograms } from "../../src/vault/programs.js";

it.each([[["psql"], true], [["psql", "pg_dump", "node20", "g++"], true], [[], true],
  [["psql -h"], false], [["./psql"], false], [["-x"], false], [["psql", "PSQL"], false], ["psql", false], [[""], false],
])("checks a program list %j", (list, valid) => expect(validPrograms(list)).toBe(valid));

it("compares names the way each system does", () => {
  expect(matchesProgram(undefined, "anything")).toBe(true);
  expect(matchesProgram(["psql"], "psql-evil", "linux")).toBe(false);
  expect(matchesProgram(["psql"], "PSQL", "linux")).toBe(false);
  expect(matchesProgram(["psql.exe"], "PSQL", "win32")).toBe(true);
  expect(matchesProgram(["npm"], "npm.cmd", "win32")).toBe(true);
});

describe.skipIf(process.platform === "win32")("finding a program", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-programs-"));
    for (const dir of ["a", "b"]) mkdirSync(join(root, dir));
    for (const file of ["a/plain", "b/plain", "b/tool", "tool"]) writeFileSync(join(root, file), "");
    for (const file of ["b/plain", "b/tool", "tool"]) chmodSync(join(root, file), 0o755);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("takes the first executable on PATH and never the current folder", () => {
    const env = { PATH: [join(root, "a"), join(root, "b")].join(":") };
    expect(findProgram("plain", env, "linux", root)).toEqual({ program: "plain", path: join(root, "b/plain") });
    expect(findProgram("tool", env, "linux", root)).toEqual({ program: "tool", path: join(root, "b/tool") });
    expect(findProgram("tool", { PATH: "" }, "linux", root)).toBeUndefined();
    expect(findProgram("./tool", env, "linux", root)).toEqual({ program: "tool", path: join(root, "tool") });
    expect(findProgram("a", { PATH: root }, "linux", root)).toBeUndefined();
  });
});
