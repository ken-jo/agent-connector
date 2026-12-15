/**
 * Site metadata drift — the strings a search index and an agent's web search
 * actually read: the landing <title>, <meta name="description">, Open Graph,
 * the JSON-LD description, the docs default description, the /coverage
 * description, the npm description, and context7.json.
 *
 * Why this exists: #307 changed the promise from "every agent CLI" to "every
 * agent host" in the README and the landing copy, and site/index.html — the
 * one file search engines index for the homepage — kept the old title and
 * description for two days. The /coverage description still said "1k+ star
 * open-source" after the star floor was removed. These strings live in files
 * no other test reads, so they need their own guard.
 *
 * Each string must (a) carry the README's promise line, (b) quote the appropriate
 * featured or registry host count, and (c) never say "agent CLI" for the scope
 * or "coverage matrix" as a stand-in for what the product covers.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ADAPTER_REGISTRY } from "../../src/adapters/registry.js";
import { featuredHostIds } from "../../site/src/featured-hosts.js";
import { DEFAULT_DESCRIPTION } from "../../site/src/components/docs/meta.js";

import { searchDocs, searchIndex } from "../../site/src/components/docs/search-index.js";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const PROMISE = "Manage your agents. Ship integrations across hosts";
const HOSTS = `${featuredHostIds.size} featured hosts`;
const STALE = [/agent CLIs?\b(?! logs of)/i, /coverage matrix/i];

function assertFresh(label: string, text: string): void {
  for (const re of STALE) {
    expect(text, `${label} still says "${re.source}"`).not.toMatch(re);
  }
}

/** Pull every attribute value / JSON string that carries user-visible copy. */
function headCopy(html: string): { title: string; descriptions: string[] } {
  const title = (html.match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? "";
  const descriptions = [
    ...html.matchAll(/name="description"\s+content="([^"]*)"/g),
    ...html.matchAll(/property="og:description"\s+content="([^"]*)"/g),
    ...html.matchAll(/name="twitter:description"\s+content="([^"]*)"/g),
    ...html.matchAll(/"description":\s*"([^"]*)"/g),
  ].map((m) => m[1]!);
  const ogTitles = [
    ...html.matchAll(/property="og:title"\s+content="([^"]*)"/g),
    ...html.matchAll(/name="twitter:title"\s+content="([^"]*)"/g),
  ].map((m) => m[1]!);
  return { title, descriptions: [...descriptions, ...ogTitles] };
}

describe("landing metadata (site/index.html) carries the promise and the featured count", () => {
  const html = read("site/index.html");
  const { title, descriptions } = headCopy(html);

  it("title is the promise line", () => {
    expect(title).toBe(`agent-connector — ${PROMISE}`);
  });

  it("meta / og / twitter / JSON-LD descriptions all quote the host count and are not stale", () => {
    // description + og:description + twitter:description + JSON-LD description
    // + og:title + twitter:title
    expect(descriptions.length).toBeGreaterThanOrEqual(6);
    const bodies = descriptions.filter((d) => !d.startsWith("agent-connector — "));
    expect(bodies.length).toBeGreaterThanOrEqual(4);
    for (const d of bodies) expect(d, d).toContain(HOSTS);
    for (const d of descriptions) assertFresh("site/index.html", d);
  });
});

describe("site and package descriptions quote their respective counts", () => {
  it("docs DEFAULT_DESCRIPTION", () => {
    expect(DEFAULT_DESCRIPTION).toContain(HOSTS);
    assertFresh("docs/meta.ts DEFAULT_DESCRIPTION", DEFAULT_DESCRIPTION);
  });

  it("/coverage description in prerender.mjs and CoveragePage.tsx agree and carry the count", () => {
    const pre = read("site/scripts/prerender.mjs");
    const page = read("site/src/components/coverage-wall/CoveragePage.tsx");
    const m = pre.match(/route: "\/coverage",[\s\S]*?description:\s*\n?\s*"([^"]+)"/);
    expect(m, "coverage page def not found in prerender.mjs").toBeTruthy();
    const desc = m![1]!;
    expect(desc).toContain(`${featuredHostIds.size} featured hosts`);
    expect(page, "CoveragePage.tsx must set the same description the prerender writes").toContain(desc);
    assertFresh("/coverage description", desc);
  });

  it("og.png subtitle in prerender.mjs", () => {
    const pre = read("site/scripts/prerender.mjs");
    const m = pre.match(/<div class="sub">([^<]*)<\/div>/);
    expect(m).toBeTruthy();
    expect(m![1]!).toContain(HOSTS);
  });

  it("package.json description + keywords name the count and the host names an agent searches for", () => {
    const pkg = JSON.parse(read("package.json")) as { description: string; keywords: string[] };
    expect(pkg.description).toContain(`${ADAPTER_REGISTRY.length} agent hosts`);
    assertFresh("package.json description", pkg.description);
    // npm search ranks on keywords; every host an agent is likely to name must be one.
    for (const kw of ["mcp", "model-context-protocol", "claude-code", "codex", "cursor", "github-copilot", "gemini-cli", "windsurf", "zed", "agent-plugins", "agent-skills"]) {
      expect(pkg.keywords, `package.json keywords missing "${kw}"`).toContain(kw);
    }
    expect(pkg.keywords.length).toBeLessThanOrEqual(25);
  });

  it("context7.json parses, quotes the count, and excludes the non-doc trees", () => {
    const c7 = JSON.parse(read("context7.json")) as { description: string; excludeFolders: string[]; rules: string[] };
    expect(c7.description).toContain(`${ADAPTER_REGISTRY.length} agent hosts`);
    for (const f of ["src", "tests", "site", "scripts"]) expect(c7.excludeFolders).toContain(f);
    expect(c7.rules.length).toBeGreaterThan(0);
    assertFresh("context7.json", JSON.stringify(c7));
  });
});

describe("README and landing agree on the promise", () => {
  it("README headline is the promise line", () => {
    expect(read("README.md")).toContain(`### ${PROMISE}.`);
  });
});

describe("public product entry points", () => {
  it("uses the same user and developer routes for the browser and static pages", async () => {
    const { productRoutes } = await import("../../site/src/product-routes.js");
    expect(productRoutes.map(p => p.route).sort()).toEqual([
      "/developers", "/users", "/users/manager", "/users/mcp", "/users/vault",
    ]);
    expect(new Set(productRoutes.map(p => p.title)).size).toBe(productRoutes.length);
    expect(new Set(productRoutes.map(p => p.description)).size).toBe(productRoutes.length);
    for (const file of ["site/scripts/prerender.mjs", "site/src/App.tsx"]) {
      expect(read(file)).toContain("productRoutes.map(");
    }
    expect(read("site/scripts/prerender.mjs")).toContain("docsRenderer.renderProductPage(page.route)");
  });

  it("distinguishes the two tasks on the homepage and keeps key entry local", () => {
    const hero = read("site/src/components/sections/Hero.tsx");
    expect(hero).toContain('to="/users"');
    expect(hero).toContain('to="/developers"');
    expect(hero).not.toContain("BRANDED_INSTALL_CMD");
    const product = read("site/src/components/product/ProductPage.tsx");
    const demo = read("site/src/components/product/VaultPreview.tsx");
    expect(demo).not.toMatch(/<(input|textarea|form)\b|\b(fetch|localStorage|sessionStorage|XMLHttpRequest)\b/);
    expect(product).toContain('to="/users/mcp?server=vault"');
    expect(product + demo).not.toMatch(/<(input|textarea)\b|\bfetch\(/);
    expect(product).toContain("Sample data");
    expect(product).toContain('to="/docs/user/vault"');
    expect(product).toContain('to="/docs/user/manager"');
  });
});

describe("documentation search", () => {
  it.each([
    ["share a key", "vault-details"],
    ["  SERVER    settings ", "manager-settings"],
    ["defineConnector", "define-connector"],
  ])("ranks the relevant destination first for %s", (query, id) => {
    expect(searchDocs(query)[0]?.id).toBe(id);
  });
  it("requires every search term", () => {
    expect(searchDocs("a nonexistentdocument")).toEqual([]);
  });
  it("keeps each palette destination unique", () => {
    expect(new Set(searchIndex.map(entry => entry.id)).size).toBe(searchIndex.length);
  });
});
