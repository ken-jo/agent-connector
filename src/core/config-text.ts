/**
 * core/config-text — change a host config file without rewriting the rest of it.
 *
 * Adapters read a config, change the parsed object and hand it back. A plain
 * parse → stringify round trip keeps the values but drops the user's comments,
 * ordering and layout. {@link updateConfigText} instead compares the changed
 * object with the current text and edits only what differs. Every edit is
 * verified by parsing the result: when it does not say exactly what the caller
 * asked for (duplicate keys, an unusual layout), the plain serializer is used,
 * so the values are always right.
 *
 * {@link writeConfigFile} replaces the file in one step, so a host or another
 * process never reads a half-written config.
 */
import TOML from "@iarna/toml";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { findNodeAtLocation, parseTree, type Node } from "jsonc-parser";
import { parseDocument, stringify as stringifyYaml } from "yaml";

import { parseJsonc } from "./jsonc.js";
import { ensureDir } from "./paths.js";

export type ConfigFormat = "json" | "toml" | "yaml";

type Path = (string | number)[];
type Table = Record<string, unknown>;

interface Format {
  parse(text: string): unknown;
  stringify(data: unknown): string;
  /** Apply the difference between `before` and `after` to `text`. May throw. */
  edit(text: string, before: unknown, after: unknown): string;
  /** Whether an edited text says what was asked for. */
  matches(edited: unknown, wanted: unknown): boolean;
}

const FORMATS: Record<ConfigFormat, Format> = {
  json: {
    parse: (text) => parseJsonc(text),
    stringify: (data) => `${JSON.stringify(data, null, 2)}\n`,
    edit: editJson,
    matches: sameData,
  },
  toml: {
    parse: (text) => TOML.parse(text),
    // @iarna/toml's stringify type wants its JsonMap; ours is structurally compatible.
    stringify: (data) => TOML.stringify(data as never),
    edit: editToml,
    // Removing the last [parent.child] or [[list]] leaves no empty parent behind.
    matches: (edited, wanted) => sameData(withoutEmpty(edited), withoutEmpty(wanted)),
  },
  yaml: {
    parse: (text) => parseYamlText(text).toJS(),
    stringify: (data) => stringifyYaml(data),
    edit: editYaml,
    matches: sameData,
  },
};

/**
 * The text of a config file after changing it to hold `data`. `current` is the
 * file's present text, or null when there is no file. Throws when `current` has
 * content that cannot be parsed: replacing it would destroy the user's config.
 */
export function updateConfigText(format: ConfigFormat, current: string | null, data: unknown): string {
  const { parse, stringify, edit, matches } = FORMATS[format];
  if (current === null || current.trim() === "") return stringify(data);
  let before: unknown;
  try {
    before = parse(current);
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0];
    throw new Error(`existing ${format.toUpperCase()} is not parseable; left untouched (fix it, then re-run): ${reason}`);
  }
  if (sameData(before, data)) return current;
  if (before != null && current !== stringify(before)) {
    try {
      const next = edit(current, before, data);
      if (matches(parse(next), data)) return next;
    } catch {
      /* an unusual layout: serialize the whole config instead */
    }
  }
  return stringify(data);
}

/** {@link updateConfigText} applied to the file at `path`. */
export function updateConfigFile(format: ConfigFormat, path: string, data: unknown): void {
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  try {
    writeConfigFile(path, updateConfigText(format, current, data));
  } catch (err) {
    throw new Error(`${basename(path)}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** True when `path` holds content that does not parse as `format`. */
export function isUnparseableConfig(format: ConfigFormat, path: string): boolean {
  try {
    const text = readFileSync(path, "utf8");
    if (text.trim() !== "") FORMATS[format].parse(text);
    return false;
  } catch {
    return existsSync(path);
  }
}

/**
 * Write `text` through a temp file in the same directory and a rename, keeping
 * the file's mode. A symlinked file is written at its target. Where a rename
 * would change more than the content (another owner, hard links) or is not
 * possible (a bind-mounted file, a file held open on Windows), the file is
 * written in place.
 */
export function writeConfigFile(path: string, text: string): void {
  ensureDir(dirname(path));
  const exists = existsSync(path);
  const target = exists ? realpathSync(path) : path;
  const stat = exists ? statSync(target) : null;
  if (stat && (stat.nlink > 1 || (process.getuid && stat.uid !== process.getuid()))) {
    writeFileSync(target, text, "utf8");
    return;
  }
  const tmp = join(dirname(target), `.${basename(target)}.ac-tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmp, text, { encoding: "utf8", flag: "wx", ...(stat ? { mode: stat.mode & 0o777 } : {}) });
    if (stat) chmodSync(tmp, stat.mode & 0o777);
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (!["EPERM", "EACCES", "EBUSY", "EXDEV"].includes(code)) throw err;
    writeFileSync(target, text, "utf8");
  }
}

// ── Comparing ────────────────────────────────────────────────────────────

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** Keys that serialize: an undefined value is the same as an absent key. */
function keysOf(table: Table): string[] {
  return Object.keys(table).filter((key) => table[key] !== undefined);
}

function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return a.toISOString() === b.toISOString();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameData(v, b[i]));
  if (!isTable(a) || !isTable(b)) return false;
  const keys = keysOf(a);
  return keys.length === keysOf(b).length && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]));
}

function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (!isTable(value)) return value;
  const entries = keysOf(value).map((key) => [key, withoutEmpty(value[key])] as const);
  return Object.fromEntries(entries.filter(([, v]) => !(Array.isArray(v) ? v.length === 0 : isTable(v) && Object.keys(v).length === 0)));
}

type ArrayStep =
  | { op: "keep"; from: number; to: number }
  | { op: "remove"; from: number }
  | { op: "change"; from: number; to: number }
  | { op: "append"; to: number };

/** How to turn `before` into `after`: drop, change in place, then append. */
function arraySteps(before: unknown[], after: unknown[]): ArrayStep[] {
  const steps: ArrayStep[] = [];
  let from = 0;
  let to = 0;
  while (from < before.length) {
    if (to < after.length && sameData(before[from], after[to])) steps.push({ op: "keep", from: from++, to: to++ });
    else if (to >= after.length || after.slice(to).every((v) => !sameData(before[from], v)) && before.length - from > after.length - to) {
      steps.push({ op: "remove", from: from++ });
    } else steps.push({ op: "change", from: from++, to: to++ });
  }
  while (to < after.length) steps.push({ op: "append", to: to++ });
  return steps;
}

interface TreeEditor {
  set(path: Path, value: unknown): void;
  remove(path: Path): void;
  append(path: Path, value: unknown): void;
}

/** Walk two JSON-like trees and apply their difference one edit at a time. */
function applyDiff(editor: TreeEditor, before: unknown, after: unknown, path: Path = []): void {
  if (sameData(before, after)) return;
  if (isTable(before) && isTable(after)) {
    for (const key of keysOf(before)) if (after[key] === undefined) editor.remove([...path, key]);
    for (const key of keysOf(after)) applyDiff(editor, before[key], after[key], [...path, key]);
  } else if (Array.isArray(before) && Array.isArray(after)) {
    let index = 0;
    for (const step of arraySteps(before, after)) {
      if (step.op === "remove") editor.remove([...path, index]);
      else if (step.op === "append") editor.append(path, after[step.to]);
      else {
        if (step.op === "change") applyDiff(editor, before[step.from], after[step.to], [...path, index]);
        index++;
      }
    }
  } else {
    editor.set(path, after);
  }
}

// ── JSON / JSONC ─────────────────────────────────────────────────────────

/** What follows a member on its own line: a comma, a comment, the line's end. */
function afterMember(text: string, offset: number): { comma: number; end: number; newline: boolean } {
  let comma = -1;
  let end = offset;
  for (let i = offset; i < text.length; ) {
    const ch = text[i] as string;
    if (ch === "\n" || text.startsWith("\r\n", i)) return { comma, end, newline: true };
    if (ch === "," && comma < 0) comma = i++;
    else if (text.startsWith("//", i)) while (i < text.length && !/[\r\n]/.test(text[i] as string)) i++;
    else if (text.startsWith("/*", i)) i = Math.max(text.indexOf("*/", i) + 2, i + 2);
    else if (/\s/.test(ch)) {
      i++;
      continue;
    } else break;
    end = i;
  }
  return { comma, end, newline: false };
}

/**
 * Edits the text around the member that changes and nothing else. (jsonc-parser
 * locates the nodes; its own `modify` also reformats the neighbouring member.)
 */
function editJson(text: string, before: unknown, after: unknown): string {
  // A one-line file has no layout worth keeping.
  if (!text.trim().includes("\n") && !/\/[/*]/.test(text)) throw new Error("no layout");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
  const splice = (start: number, end: number, insert: string): void => {
    text = text.slice(0, start) + insert + text.slice(end);
  };
  const nodeAt = (path: Path): Node => {
    const root = parseTree(text, [], { allowTrailingComma: true });
    const node = root && findNodeAtLocation(root, path);
    if (!node) throw new Error("not found");
    return node;
  };
  const lineStart = (offset: number) => text.lastIndexOf("\n", offset - 1) + 1;
  const indentAt = (offset: number) => /^[ \t]*/.exec(text.slice(lineStart(offset)))?.[0] ?? "";
  const render = (value: unknown, indent: string) => JSON.stringify(value, null, unit).replace(/\n/g, `${eol}${indent}`);

  const insert = (container: Node, key: string | null, value: unknown): void => {
    const label = key === null ? "" : `${JSON.stringify(key)}: `;
    const last = container.children?.at(-1);
    const close = container.offset + container.length - 1;
    if (!last) {
      const base = indentAt(container.offset);
      const inner = text.slice(container.offset + 1, close).trimEnd();
      splice(container.offset + 1, close, `${inner}${eol}${base}${unit}${label}${render(value, base + unit)}${eol}${base}`);
      return;
    }
    const lastEnd = last.offset + last.length;
    const tail = afterMember(text, lastEnd);
    if (!tail.newline) {
      splice(lastEnd, lastEnd, `, ${label}${JSON.stringify(value)}`);
      return;
    }
    const indent = indentAt(last.offset);
    splice(tail.end, tail.end, `${eol}${indent}${label}${render(value, indent)}${tail.comma >= 0 ? "," : ""}`);
    if (tail.comma < 0) splice(lastEnd, lastEnd, ",");
  };

  const remove = (path: Path): void => {
    const value = nodeAt(path);
    const node = value.parent?.type === "property" ? value.parent : value;
    const container = node.parent as Node;
    const index = container.children?.indexOf(node) ?? -1;
    const previous = container.children?.[index - 1];
    const tail = afterMember(text, node.offset + node.length);
    const start = lineStart(node.offset);
    const ownLine = tail.newline && text.slice(start, node.offset).trim() === "";
    if (ownLine) splice(start, text.indexOf("\n", tail.end) + 1, "");
    else if (tail.comma >= 0) splice(node.offset, tail.comma + 1 + (text[tail.comma + 1] === " " ? 1 : 0), "");
    else splice(previous && !ownLine ? previous.offset + previous.length : node.offset, node.offset + node.length, "");
    if (ownLine && tail.comma < 0 && previous) {
      const { comma } = afterMember(text, previous.offset + previous.length);
      if (comma >= 0) splice(comma, comma + 1, "");
    }
    const left = nodeAt(path.slice(0, -1));
    if (left.children?.length === 0 && text.slice(left.offset + 1, left.offset + left.length - 1).trim() === "") {
      splice(left.offset + 1, left.offset + left.length - 1, "");
    }
  };

  applyDiff(
    {
      set: (path, value) => {
        const root = parseTree(text, [], { allowTrailingComma: true });
        const node = root && findNodeAtLocation(root, path);
        if (node) splice(node.offset, node.offset + node.length, render(value, indentAt(node.offset)));
        else insert(nodeAt(path.slice(0, -1)), String(path.at(-1)), value);
      },
      remove,
      append: (path, value) => insert(nodeAt(path), null, value),
    },
    before,
    after,
  );
  return text;
}

// ── YAML ─────────────────────────────────────────────────────────────────

function parseYamlText(text: string) {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw doc.errors[0];
  return doc;
}

function editYaml(text: string, before: unknown, after: unknown): string {
  const doc = parseYamlText(text);
  applyDiff(
    {
      set: (path, value) => doc.setIn(path, doc.createNode(value)),
      remove: (path) => void doc.deleteIn(path),
      append: (path, value) => doc.addIn(path, doc.createNode(value)),
    },
    before,
    after,
  );
  const indent = /^( +)\S/m.exec(text)?.[1]?.length ?? 2;
  const out = doc.toString({
    lineWidth: 0,
    indent,
    indentSeq: !/^( *)[^\s#-][^\n]*:[ \t]*\r?\n(?:[ \t]*#[^\n]*\n)*\1- /m.test(text),
    flowCollectionPadding: !/[{[][^\s{}[\]]/.test(text),
  });
  return text.includes("\r\n") ? out.replace(/\r?\n/g, "\r\n") : out;
}

// ── TOML ─────────────────────────────────────────────────────────────────

/** A `[table]` header, or one `key = value` with its section. */
interface TomlItem {
  kind: "table" | "array-table" | "value";
  /** Where the item sits in the parsed config; array tables include their index. */
  path: Path;
  /** Start of the line. */
  start: number;
  /** End of the code, before any trailing comment. */
  end: number;
  /** Start of the next line. */
  lineEnd: number;
}

/**
 * Locate every header and `key = value` in TOML text. Values may span lines
 * (multi-line strings and arrays), so strings and brackets are tracked.
 * Key paths are read by the TOML parser itself.
 */
function scanToml(text: string): TomlItem[] {
  const items: TomlItem[] = [];
  const counts = new Map<string, number>();
  let section: Path = [];
  let pos = 0;
  while (pos < text.length) {
    const start = pos;
    let depth = 0;
    let end = pos;
    let equals = -1;
    for (; pos < text.length; pos++) {
      const ch = text[pos] as string;
      if (ch === "\n" && depth === 0) break;
      if (ch === "#") {
        while (pos + 1 < text.length && text[pos + 1] !== "\n") pos++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = text.startsWith(ch.repeat(3), pos) ? ch.repeat(3) : ch;
        pos += quote.length;
        while (pos < text.length && !text.startsWith(quote, pos)) pos += ch === '"' && text[pos] === "\\" ? 2 : 1;
        pos += quote.length - 1;
        // A multi-line string may end with up to two quotes of its own.
        while (quote.length === 3 && text[pos + 1] === ch) pos++;
      } else if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      else if (ch === "=" && depth === 0 && equals < 0) equals = pos;
      if (!/\s/.test(ch)) end = pos + 1;
    }
    const lineEnd = Math.min(++pos, text.length);
    const code = text.slice(start, end).trim();
    if (code === "") continue;
    if (equals >= 0) {
      const key = keyPath(TOML.parse(`${text.slice(start, equals)}= 1`));
      items.push({ kind: "value", path: [...section, ...key], start, end, lineEnd });
      continue;
    }
    const isArray = code.startsWith("[[");
    const names = keyPath(TOML.parse(isArray ? code.slice(1, -1) : code));
    // Point through the latest element of any enclosing array of tables.
    const path: Path = [];
    names.forEach((name, i) => {
      path.push(name);
      const id = JSON.stringify(path);
      const count = counts.get(id);
      if (isArray && i === names.length - 1) {
        counts.set(id, (count ?? 0) + 1);
        path.push(count ?? 0);
      } else if (count !== undefined) path.push(count - 1);
    });
    section = path;
    items.push({ kind: isArray ? "array-table" : "table", path, start, end, lineEnd });
  }
  return items;
}

/** The single key path in a parsed one-key document. */
function keyPath(value: unknown): string[] {
  const path: string[] = [];
  while (isTable(value) && Object.keys(value).length === 1) {
    const key = Object.keys(value)[0] as string;
    path.push(key);
    value = value[key];
  }
  return path;
}

function startsWith(path: Path, prefix: Path): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => part === path[i]);
}

function editToml(text: string, before: unknown, after: unknown): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const items = scanToml(text);
  const edits: { start: number; end: number; text: string }[] = [];
  const appended: string[] = [];
  const render = (data: unknown) => TOML.stringify(data as never).trim();
  const nest = (path: Path, value: unknown): unknown =>
    path.reduceRight<unknown>((inner, part) => (typeof part === "number" ? [inner] : { [part]: inner }), value);

  /** Delete whole lines and, before a table, the blank lines that set it apart. */
  const cut = (from: TomlItem, end: number): void => {
    let start = from.start;
    if (from.kind !== "value") {
      for (let blank; (blank = /(?:^|\n)([ \t]*\r?\n)$/.exec(text.slice(0, start))); ) start -= (blank[1] as string).length;
    }
    edits.push({ start, end, text: "" });
  };

  const remove = (path: Path): void => {
    const owned = items.filter((item) => startsWith(item.path, path));
    if (owned.length === 0) throw new Error("not found");
    // Neighbouring items go in one cut; comments after the last one stay.
    for (let i = 0; i < owned.length; i++) {
      const first = owned[i] as TomlItem;
      while (i + 1 < owned.length && items.indexOf(owned[i + 1] as TomlItem) === items.indexOf(owned[i] as TomlItem) + 1) i++;
      cut(first, (owned[i] as TomlItem).lineEnd);
    }
  };

  const add = (path: Path, value: unknown): void => {
    // `parent = {}` cannot be extended by a later [parent.child] table.
    for (const item of items) {
      if (item.kind === "value" && item.path.length < path.length && startsWith(path, item.path)) cut(item, item.lineEnd);
    }
    const isSection = isTable(value) || (Array.isArray(value) && value.length > 0 && value.every(isTable));
    if (isSection && !path.some((part) => typeof part === "number")) {
      appended.push(render(nest(path, value)));
      return;
    }
    const parent = path.slice(0, -1);
    const line = render({ [path.at(-1) as string]: value });
    const siblings = items.filter((item) => item.path.length === path.length - (item.kind === "value" ? 0 : 1) && startsWith(item.path, parent));
    const last = siblings.at(-1);
    if (last) {
      const lead = last.lineEnd > 0 && text[last.lineEnd - 1] !== "\n" ? eol : "";
      edits.push({ start: last.lineEnd, end: last.lineEnd, text: `${lead}${line}${eol}` });
    } else if (parent.length === 0) edits.push({ start: 0, end: 0, text: `${line}${eol}` });
    else appended.push(render(nest(path, value)));
  };

  const diff = (a: unknown, b: unknown, path: Path): void => {
    if (sameData(a, b)) return;
    if (isTable(a) && isTable(b)) {
      for (const key of keysOf(a)) if (b[key] === undefined) remove([...path, key]);
      for (const key of keysOf(b)) {
        if (a[key] === undefined) add([...path, key], b[key]);
        else diff(a[key], b[key], [...path, key]);
      }
      return;
    }
    const inline = items.find((item) => item.kind === "value" && item.path.length === path.length && startsWith(item.path, path));
    if (inline) {
      if (isTable(b) || (Array.isArray(b) && b.some(isTable))) {
        cut(inline, inline.lineEnd);
        add(path, b);
        return;
      }
      const lead = /^[ \t]*/.exec(text.slice(inline.start))?.[0] ?? "";
      edits.push({ start: inline.start, end: inline.end, text: lead + render({ [path.at(-1) as string]: b }) });
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && b.every(isTable)) {
      for (const step of arraySteps(a, b)) {
        if (step.op === "remove") remove([...path, step.from]);
        else if (step.op === "append") appended.push(render(nest(path, [b[step.to]])));
        else if (step.op === "change") diff(a[step.from], b[step.to], [...path, step.from]);
      }
      return;
    }
    remove(path);
    add(path, b);
  };

  diff(before, after, []);
  for (const edit of edits.sort((x, y) => y.start - x.start || y.end - x.end)) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  for (const block of appended) {
    if (text !== "" && !text.endsWith("\n")) text += eol;
    text += `${text === "" ? "" : eol}${block.replace(/\r?\n/g, eol)}${eol}`;
  }
  return text;
}
