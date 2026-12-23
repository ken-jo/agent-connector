import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import { Pages } from "../../src/local/pages.js";

class Stream extends EventEmitter {
  lines: unknown[] = [];
  open = true;
  writeHead() {}
  write(text: string) { this.lines.push(JSON.parse(text)); }
  end() { this.open = false; this.emit("close"); }
}
function tab(pages: Pages, token: string, visible: boolean) {
  const stream = new Stream();
  pages.connect(token, visible, stream as unknown as ServerResponse);
  return stream;
}

it("asks in a tab the user can see, and otherwise lets a new one open", () => {
  const pages = new Pages(() => {});
  expect(pages.show("approvals")).toBe(false);
  const first = tab(pages, "a", true);
  expect(pages.show("approvals")).toBe(true);
  expect(first.lines).toEqual([{}, { show: "approvals" }]);
  pages.see("a", false);
  expect(pages.show("approvals")).toBe(false);
  // The new tab replaces the hidden one.
  const second = tab(pages, "b", true);
  expect(first.lines.at(-1)).toEqual({ replaced: true });
  expect(first.open).toBe(false);
  expect(pages.show("keys")).toBe(true);
  expect(second.lines.at(-1)).toEqual({ show: "keys" });
});

it("keeps a tab that only reconnects", () => {
  const pages = new Pages(() => {});
  const before = tab(pages, "a", true);
  const after = tab(pages, "a", true);
  expect(before.lines).toEqual([{}]);
  expect(before.open).toBe(false);
  expect(pages.show("keys")).toBe(true);
  expect(after.lines).toHaveLength(2);
});

it("reports a tab that closes as it is given a request, but not one closed later", () => {
  const lost = vi.fn();
  let time = 10_000;
  const pages = new Pages(lost, () => time);
  const early = tab(pages, "a", true);
  early.end();
  expect(lost).not.toHaveBeenCalled();
  const given = tab(pages, "b", true);
  pages.show("approvals");
  time += 500;
  given.end();
  expect(lost).toHaveBeenCalledOnce();
  expect(pages.show("approvals")).toBe(false);
  const read = tab(pages, "c", true);
  pages.show("approvals");
  time += 5000;
  read.end();
  expect(lost).toHaveBeenCalledOnce();
});
