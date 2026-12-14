import * as React from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Monitor, Code2, BookOpen } from "lucide-react";
import { Nav } from "@/components/sections/Nav";
import { Footer } from "@/components/sections/Footer";
import { SkipLink } from "@/components/ui/skip-link";

import {
  DocsSearchButton,
  DocsSearchDialog,
  useDocsSearch,
} from "./DocsSearch";
import { DEFAULT_DESCRIPTION, setMetaDescription } from "./meta";

const CONTENT_ID = "docs-content";

/**
 * /docs — the docs chooser. The docs fork into route-level guides, developer,
 * and user tracks; this page is the fork. ⌘K search works from here too. The
 * full interactive coverage matrix lives on its own dedicated /coverage page
 * (linked from the header nav), not here.
 */
export function DocsChooser() {
  const { open: searchOpen, setOpen: setSearchOpen } = useDocsSearch();

  React.useEffect(() => {
    document.title = "Docs — agent-connector";
    setMetaDescription(DEFAULT_DESCRIPTION);
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div className="ac-product ac-interior flex min-h-dvh flex-col">
      <SkipLink targetId={CONTENT_ID} />
      <Nav />
      <main id={CONTENT_ID} tabIndex={-1} className="flex-1 pb-20 outline-none">
        <div className="ac-container">
          <div className="ac-center ac-copy">
            <span className="ac-label ac-ink">Documentation</span>
            <h1>Find your <em>guide.</em></h1>
            <div className="mt-7 flex justify-center">
              <DocsSearchButton onClick={() => setSearchOpen(true)} />
            </div>
          </div>
          <div className="ac-tools ac-guides">
            <section>
              <Monitor className="ac-ink" aria-hidden="true" />
              <h2>For users</h2>
              <p>Set up tools on your computer and control what your agents can access.</p>
              <Link className="ac-task" to="/docs/user/manager">Inspect tools with Harness Manager <ArrowRight /></Link>
              <Link className="ac-task" to="/docs/user/vault">Save API keys in Agent Vault <ArrowRight /></Link>
              <Link className="ac-task" to="/docs/user/usage">Review conversation totals <ArrowRight /></Link>
              <Link className="ac-more" to="/docs/user">All user guides <ArrowRight /></Link>
            </section>
            <section>
              <Code2 className="ac-ink" aria-hidden="true" />
              <h2>For developers</h2>
              <p>Define an integration, ship it to your users and check how your tools perform.</p>
              <Link className="ac-task" to="/docs/dev/quick-start">Build your first connector <ArrowRight /></Link>
              <Link className="ac-task" to="/docs/dev/packaging">Package and distribute <ArrowRight /></Link>
              <Link className="ac-task" to="/docs/dev/telemetry-overview">Measure per-tool usage <ArrowRight /></Link>
              <Link className="ac-more" to="/docs/dev">SDK reference <ArrowRight /></Link>
            </section>
          </div>
          <section className="ac-connect">
            <BookOpen className="ac-ink" aria-hidden="true" />
            <div>
              <h2>New to MCP?</h2>
              <p>Learn how agents, servers and tools work together.</p>
            </div>
            <Link className="ac-button" to="/docs/guides/mcp-beginner">Read the introduction <ArrowRight /></Link>
          </section>
        </div>
      </main>
      <Footer />

      {/* ⌘K command palette (spans all docs tracks) */}
      <DocsSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
