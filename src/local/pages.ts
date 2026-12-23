import type { ServerResponse } from "node:http";

type Page = "approvals" | "keys";
interface Tab { res: ServerResponse; visible: boolean }

/**
 * The browser tabs of one process. Each keeps a request open, so its end shows
 * at once that the tab was closed. A tab the user can see takes the next
 * request. A hidden one cannot come forward by itself, so a new tab replaces it.
 */
export class Pages {
  private readonly tabs = new Map<string, Tab>();
  private shown = 0;

  /** `lost` runs when a tab closes just after it was given a request. */
  constructor(private readonly lost: () => void, private readonly now = Date.now) {}

  connect(token: string, visible: boolean, res: ServerResponse) {
    for (const [other, tab] of this.tabs) {
      this.tabs.delete(other);
      if (other !== token) tab.res.write(JSON.stringify({ replaced: true }) + "\n");
      tab.res.end();
    }
    const tab = { res, visible };
    this.tabs.set(token, tab);
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    res.write("{}\n");
    res.once("close", () => {
      if (this.tabs.get(token) !== tab) return;
      this.tabs.delete(token);
      if (this.now() - this.shown < 3000) this.lost();
    });
  }

  see(token: string, visible: boolean) {
    const tab = this.tabs.get(token);
    if (tab) tab.visible = visible;
  }

  /** False when no tab is in view. */
  show(page: Page) {
    const tab = [...this.tabs.values()].find(entry => entry.visible);
    if (!tab) return false;
    this.shown = this.now();
    tab.res.write(JSON.stringify({ show: page }) + "\n");
    return true;
  }

  close() {
    this.tabs.clear();
  }
}
