import { ArrowRight, Braces, KeyRound, Laptop, Network, PackageOpen, Plug } from "lucide-react";
import { Link } from "react-router-dom";
import { featuredPlatforms } from "@/featured-hosts";

const paths = [
  {
    label: "For users", title: "Manage your workspace", to: "/users",
    links: [
      { icon: Laptop, title: "Check tools and usage in Harness Manager", to: "/users/manager" },
      { icon: KeyRound, title: "Manage keys in Agent Vault", to: "/users/vault" },
      { icon: Plug, title: "Connect an agent with MCP", to: "/users/mcp" },
    ],
  },
  {
    label: "For developers", title: "Ship a connector", to: "/developers",
    links: [
      { icon: Braces, title: "Preview host settings in the SDK", to: "/developers" },
      { icon: PackageOpen, title: "Build a package with the wizard", to: "/wizard" },
      { icon: Network, title: `Compare ${featuredPlatforms.length} featured hosts`, to: "/coverage" },
    ],
  },
];

export function Audiences() {
  return (
    <section id="audiences" aria-label="Choose a task" className="ac-container ac-tracks">
      {paths.map(({label, title, to, links}) => (
        <article key={to}>
          <Link className="ac-label ac-ink" to={to}>{label} ↗</Link>
          <h2>{title}</h2>
          {links.map(({ icon: Icon, title, to }) => (
            <Link key={to} to={to} className="ac-task">
              <Icon aria-hidden="true" size={19} /><span>{title}</span><ArrowRight aria-hidden="true" size={17} />
            </Link>
          ))}
        </article>
      ))}
    </section>
  );
}
