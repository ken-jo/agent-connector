/**
 * Host config files belong to the user: installing or removing an entry may
 * only touch that entry, never the comments and layout around it.
 */
import TOML from "@iarna/toml";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { type ConfigFormat, updateConfigText, writeConfigFile } from "../../src/core/config-text.js";
import { parseJsonc } from "../../src/core/jsonc.js";

const parse: Record<ConfigFormat, (t: string) => any> = {
  json: (t) => parseJsonc(t),
  toml: (t) => TOML.parse(t),
  yaml: (t) => parseYaml(t),
};

/** Apply `change` to the parsed config and return the new text. */
function edit(format: ConfigFormat, text: string, change: (cfg: any) => void): string {
  const cfg = parse[format](text);
  change(cfg);
  return updateConfigText(format, text, cfg);
}

describe("updateConfigText: JSON", () => {
  const text = `// top
{
    // keep me
    "size": 16, // inline
    "mcpServers": {
        /* mine */
        "mine": { "command": "x" },
    },
}
`;
  it("adds and removes an entry without touching comments or indentation", () => {
    const added = edit("json", text, (c) => (c.mcpServers.acme = { command: "node", args: ["a"] }));
    for (const s of ["// top", "    // keep me", "// inline", "/* mine */", '{ "command": "x" }']) expect(added).toContain(s);
    expect(parseJsonc<any>(added).mcpServers.acme).toEqual({ command: "node", args: ["a"] });
    expect(added).toMatch(/\n {8}"acme"/);

    const removed = edit("json", added, (c) => delete c.mcpServers.acme);
    expect(removed).toBe(text);
  });

  it("keeps comments in arrays when elements are appended, replaced or removed", () => {
    const src = `{\n  "hooks": [\n    // first\n    { "id": 1 },\n    { "id": 2 },\n    // last\n    { "id": 3 }\n  ]\n}\n`;
    const out = edit("json", src, (c) => {
      c.hooks.splice(1, 1);
      c.hooks.push({ id: 4 });
    });
    expect(parseJsonc<any>(out).hooks).toEqual([{ id: 1 }, { id: 3 }, { id: 4 }]);
    expect(out).toContain("// first");
    expect(out).toContain("// last");
  });

  it.each([
    '{\n  "a": 1, // x\n  "s": {}\n}\n',
    '{\n  "a": 1, // x\n  "s": { "m": 1 } // y\n}\n',
    '// c\n{ "a": 1, "s": { "m": [1, 2] } }',
    '// c\n{\n  "s": {\n    "m": 1 // last\n    // tail\n  }\n}',
  ])("gives back the exact text after add and remove: %j", (src) => {
    const added = edit("json", src, (c) => (c.s.acme = { command: "n", args: ["a"] }));
    expect(parseJsonc<any>(added).s.acme).toEqual({ command: "n", args: ["a"] });
    expect(edit("json", added, (c) => delete c.s.acme)).toBe(src);
  });

  it("keeps CRLF line endings and tabs", () => {
    const out = edit("json", '{\r\n\t"a": 1 // x\r\n}\r\n', (c) => (c.b = { c: 2 }));
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
    expect(out).toMatch(/\r\n\t"b"/);
    expect(out).toContain('"a": 1, // x\r\n');
  });

  it("falls back to correct data when the text has duplicate keys", () => {
    const out = edit("json", '{ "a": 1, "a": 2 }', (c) => (c.a = 3));
    expect(parseJsonc(out)).toEqual({ a: 3 });
  });
});

describe("updateConfigText: TOML", () => {
  const text = `# My setup
model = "gpt" # keep on this one
notes = """
[not.a.table]
"""
list = [
  "a", # one
]

# Work only
[projects."/srv/a.b"]
trust_level = "trusted"

[mcp_servers.mine] # my server
command = "mine"

# trailing note
[tui]
theme = "x"
`;
  it("round-trips an added table back to the exact original text", () => {
    const added = edit("toml", text, (c) => ((c.mcp_servers as any).acme = { command: "node", args: ["a"], env: { K: "v" } }));
    expect(added.startsWith(text)).toBe(true);
    expect((TOML.parse(added) as any).mcp_servers.acme).toEqual({ command: "node", args: ["a"], env: { K: "v" } });
    expect(edit("toml", added, (c) => delete c.mcp_servers.acme)).toBe(text);
  });

  it("removes a table in the middle and keeps the next section's comment", () => {
    const out = edit("toml", text, (c) => delete c.mcp_servers.mine);
    expect(out).not.toContain("my server");
    expect(out).toContain("# trailing note\n[tui]");
    expect(out).toContain("# Work only");
  });

  it("updates a nested value and a root value in place", () => {
    const out = edit("toml", text, (c) => {
      c.mcp_servers.mine.command = "other";
      c.mcp_servers.mine.args = ["z"];
      c.model = "new";
      c.added = 1;
    });
    expect(out).toContain('model = "new" # keep on this one');
    expect(out).toContain("[mcp_servers.mine] # my server");
    const cfg = TOML.parse(out) as any;
    expect(cfg.mcp_servers.mine).toEqual({ command: "other", args: ["z"] });
    expect(cfg.added).toBe(1);
    expect(cfg.tui).toEqual({ theme: "x" });
  });

  it("adds after an empty inline table left by an earlier release", () => {
    const out = edit("toml", '# c\nmcp_servers = { }\n\n[x]\ny = 1 # d\n', (c) => (c.mcp_servers.acme = { command: "n" }));
    expect((TOML.parse(out) as any).mcp_servers).toEqual({ acme: { command: "n" } });
    expect(out).toContain("# c");
    expect(out).toContain("# d");
  });

  it("appends to and removes from an array of tables", () => {
    const src = '# c\n[[hooks]]\nevent = "A" # mine\n\n[[hooks]]\nevent = "B"\n\n[z]\nq = 1 # e\n';
    const added = edit("toml", src, (c) => c.hooks.push({ event: "C" }));
    expect((TOML.parse(added) as any).hooks.map((h: any) => h.event)).toEqual(["A", "B", "C"]);
    expect(edit("toml", added, (c) => c.hooks.pop())).toBe(src);
    const less = edit("toml", src, (c) => c.hooks.splice(1, 1));
    expect((TOML.parse(less) as any).hooks).toEqual([{ event: "A" }]);
    for (const s of ["# c", "# mine", "# e"]) expect(less).toContain(s);
  });

  it("adds a table after an empty array left by an earlier release", () => {
    const out = edit("toml", '# c\nservers = [ ]\nz = 1\n', (c) => c.servers.push({ name: "a" }));
    expect(TOML.parse(out)).toEqual({ servers: [{ name: "a" }], z: 1 });
    expect(out).toContain("# c");
  });

  it("keeps dates, floats and big integers", () => {
    const src = "# c\nwhen = 2024-01-02T03:04:05Z\nbig = 9007199254740993\nr = 1.0\n";
    expect(edit("toml", src, (c) => (c.s = { a: 1 })).startsWith(src)).toBe(true);
  });
});

describe("updateConfigText: YAML", () => {
  it("adds and removes an entry and keeps comments, anchors and quoting", () => {
    const src = `# My config\nmodel: 'x' # why\nbase: &b { k: 1 }\nref: *b\n\nextensions:\n  # mine\n  mine:\n    cmd: a\n`;
    const added = edit("yaml", src, (c) => (c.extensions.acme = { cmd: "node", args: ["a"] }));
    for (const s of ["# My config", "'x' # why", "&b", "*b", "# mine"]) expect(added).toContain(s);
    expect(parseYaml(added).extensions.acme).toEqual({ cmd: "node", args: ["a"] });
    expect(edit("yaml", added, (c) => delete c.extensions.acme)).toBe(src);
  });

  it("edits a sequence of maps", () => {
    const src = `mcpServers:\n  # one\n  - name: a\n  - name: b\n`;
    const out = edit("yaml", src, (c) => {
      c.mcpServers.shift();
      c.mcpServers.push({ name: "c" });
    });
    expect(parseYaml(out).mcpServers).toEqual([{ name: "b" }, { name: "c" }]);
  });
});

describe("updateConfigText: files it must not guess about", () => {
  it.each([
    ["json", '{ "a": '],
    ["toml", 'a = "unterminated\n'],
    ["yaml", "a: [1,\nb: }"],
  ] as const)("refuses to replace unreadable %s", (format, text) => {
    expect(() => updateConfigText(format, text, { x: 1 })).toThrow(/not parseable/);
  });

  it("creates new content when the file is absent or blank", () => {
    expect(updateConfigText("json", null, { a: 1 })).toBe('{\n  "a": 1\n}\n');
    expect(updateConfigText("json", " \n", { a: 1 })).toBe('{\n  "a": 1\n}\n');
  });
});

describe.skipIf(process.platform === "win32")("writeConfigFile", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "ac-cfgtext-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("replaces the file in one step, keeping its mode and leaving no temp file", () => {
    const p = join(dir, "a.json");
    writeFileSync(p, "old");
    chmodSync(p, 0o600);
    const before = statSync(p).ino;
    writeConfigFile(p, "new");
    expect(readFileSync(p, "utf8")).toBe("new");
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(p).ino).not.toBe(before);
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });

  it("writes through a symlinked file instead of replacing the link", () => {
    mkdirSync(join(dir, "dot"));
    writeFileSync(join(dir, "dot", "a"), "old");
    symlinkSync(join(dir, "dot", "a"), join(dir, "a"));
    writeConfigFile(join(dir, "a"), "new");
    expect(lstatSync(join(dir, "a")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, "dot", "a"), "utf8")).toBe("new");
  });
});
