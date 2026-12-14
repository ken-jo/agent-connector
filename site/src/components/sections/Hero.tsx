import { ArrowRight, Code2, Monitor } from "lucide-react";
import { Link } from "react-router-dom";
import { featuredPlatforms } from "@/featured-hosts";
import { HostPreview } from "@/components/product/HostPreview";

export function Hero() {
  return (
    <section id="top" className="ac-sky">
      <div className="ac-container ac-home">
        <div className="ac-intro">
          <Link to="/coverage" className="ac-badge">
            <span />{featuredPlatforms.length} featured hosts <ArrowRight aria-hidden="true" size={15} />
          </Link>
          <h1>Your tools.<br /><em>Across agents.</em></h1>
          <p>Manage tools and API keys on your computer. Build one connector to bring your MCP server to multiple agents.</p>
          <div className="ac-actions">
            <Link className="ac-button primary" to="/users"><Monitor aria-hidden="true" />Manage my agents</Link>
            <Link className="ac-button" to="/developers"><Code2 aria-hidden="true" />Build a connector</Link>
          </div>
        </div>
        <HostPreview />
      </div>
    </section>
  );
}
