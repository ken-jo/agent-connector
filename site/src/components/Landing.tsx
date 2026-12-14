import * as React from "react";
import { useLocation } from "react-router-dom";
import {
  DEFAULT_DESCRIPTION,
  setMetaDescription,
} from "@/components/docs/meta";
import { SkipLink } from "@/components/ui/skip-link";
import { Nav } from "@/components/sections/Nav";
import { Hero } from "@/components/sections/Hero";
import { Audiences } from "@/components/sections/Audiences";
import { CoverageMarquee } from "@/components/sections/CoverageMarquee";
import "@/components/product/product.css";
import { Footer } from "@/components/sections/Footer";

const LANDING_TITLE = "agent-connector — Manage your agents. Ship integrations across hosts";

export function Landing() {
  const { hash } = useLocation();

  React.useEffect(() => {
    document.title = LANDING_TITLE;
    setMetaDescription(DEFAULT_DESCRIPTION);

    const id = hash.replace(/^#/, "");
    if (!id) {
      window.scrollTo({ top: 0 });
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView({ block: "start" });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash]);

  return (
    <div className="ac-product relative min-h-dvh bg-background">
      <SkipLink />
      <Nav />
      <main id="main-content" tabIndex={-1} className="outline-none">
        <Hero />
        <Audiences />
        <CoverageMarquee />
      </main>
      <Footer />
    </div>
  );
}
