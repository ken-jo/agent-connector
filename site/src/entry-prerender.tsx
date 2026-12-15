/**
 * Build-time entry used by scripts/prerender.mjs (via `vite build --ssr`) to
 * render each docs section to static HTML.
 *
 * Why: the site is a client-rendered SPA. Without this, every prerendered docs
 * page carried only <title> and <meta description> — the body arrived when
 * React ran in the browser. Search engines execute JavaScript; most AI/agent
 * crawlers (ClaudeBot, GPTBot, OAI-SearchBot, PerplexityBot, …) do not, so
 * they saw a heading and nothing else. Putting the section markup into the
 * HTML shell makes the page readable to a client that does not run scripts.
 *
 * Only the section itself is rendered — no sidebar, search palette or layout
 * chrome — because those components touch window/localStorage and the client
 * bundle replaces the whole #root on mount anyway (createRoot().render()).
 * Code blocks render their plain <pre> fallback; shiki highlighting stays a
 * client-side effect.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { Route, Routes, StaticRouter } from "react-router";

import { DocsChooser } from "@/components/docs/DocsChooser";
import { CoveragePage } from "@/components/coverage-wall/CoveragePage";
import { Landing } from "@/components/Landing";
import ProductPage from "@/components/product/ProductPage";
import type { ProductRoute } from "@/product-routes";
import { AgentArchitecturePage } from "@/components/agents/AgentArchitecturePage";
import { blogPostBySlug } from "@/components/blog/blog-data";
import { sectionRegistry } from "@/components/docs/DocsContent";
import { DocsLayout } from "@/components/docs/DocsLayout";
import { trackOrder, trackOfSection, tracks, type TrackId } from "@/components/docs/docs-data";
import { AgentHostArchitectureStudyPage } from "@/components/study/AgentHostArchitectureStudyPage";

export { trackOrder, tracks };

/** Static HTML for one docs section, or null when the id has no component. */
export function renderDocsSection(sectionId: string, route: string): string | null {
  const Section = sectionRegistry[sectionId];
  if (!Section) return null;
  return renderToStaticMarkup(
    <StaticRouter location={route}>
      <DocsLayout activeId={sectionId} track={trackOfSection[sectionId]}>
        <div className="space-y-14">
          <Section />
        </div>
      </DocsLayout>
    </StaticRouter>,
  );
}

/** Every (track, section, route) the prerender should render. */
export function docsSectionRoutes(): { track: TrackId; sectionId: string; route: string }[] {
  const out: { track: TrackId; sectionId: string; route: string }[] = [];
  for (const track of Object.keys(tracks) as TrackId[]) {
    for (const sectionId of trackOrder[track]) {
      out.push({ track, sectionId, route: `${tracks[track].basePath}/${sectionId}` });
    }
  }
  return out;
}

/**
 * Static HTML for one blog post: the article header and sections, without the
 * nav and footer chrome (the client bundle renders the full page on mount).
 */
export function renderBlogPost(slug: string, route: string): string | null {
  const post = blogPostBySlug[slug];
  if (!post) return null;
  return renderToStaticMarkup(
    <StaticRouter location={route}>
      <main data-prerender="blog" className="mx-auto w-full max-w-3xl px-6 py-14">
        <article>
          <header>
            <p className="font-mono text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">{post.category}</p>
            <h1 className="mt-3 text-3xl font-bold tracking-tight">{post.title}</h1>
            <p className="mt-5 text-base leading-relaxed text-muted-foreground">{post.description}</p>
            <p className="mt-5 text-sm text-muted-foreground">
              {post.date} · {post.readingMinutes} min read
            </p>
            <figure className="mt-8 overflow-hidden rounded-lg border border-border">
              <img src={post.heroImage.src} alt={post.heroImage.alt} width={1200} height={630} />
              <figcaption className="px-4 py-2 text-xs text-muted-foreground">{post.heroImage.caption}</figcaption>
            </figure>
          </header>
          <div className="mt-10 space-y-9">
            {post.sections.map((section) => (
              <section key={section.heading}>
                <h2 className="text-xl font-semibold tracking-tight">{section.heading}</h2>
                <div className="mt-3 space-y-4 text-base leading-7 text-muted-foreground">
                  {section.body.map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </article>
      </main>
    </StaticRouter>,
  );
}

/**
 * Static HTML for the /agents archive index or one /agents/:platformId page.
 * These pages carry their own Nav/Footer, and the detail page reads its id via
 * useParams, so they render through real <Routes> under a StaticRouter.
 */
export function renderAgentsPage(route: string): string | null {
  const html = renderToStaticMarkup(
    <StaticRouter location={route}>
      <Routes>
        <Route path="/agents" element={<AgentHostArchitectureStudyPage />} />
        <Route path="/agents/:platformId" element={<AgentArchitecturePage />} />
      </Routes>
    </StaticRouter>,
  );
  return html.length > 0 ? html : null;
}

export function renderProductPage(route: ProductRoute | "/" | "/docs" | "/coverage"): string {
  return renderToStaticMarkup(
    <StaticRouter location={route}>
      {route === "/" ? <Landing />
        : route === "/docs" ? <DocsChooser />
        : route === "/coverage" ? <CoveragePage />
        : <ProductPage route={route} />}
    </StaticRouter>,
  );
}
