import { Link } from "react-router-dom";
import { GithubIcon } from "@/components/ui/github-icon";
import { REPO_URL } from "@/data";
import { BrandMark } from "./Nav";
import { navigationGroups } from "./navigation";

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto max-w-6xl px-6 py-14">
        <div className="grid grid-cols-2 gap-8 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
          <div className="col-span-2 lg:col-span-1">
            <Link to="/" className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight">
              <span className="size-8 rounded-[10px] bg-foreground text-background"><BrandMark /></span>
              agent-connector
            </Link>
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted-foreground">
              Manage local agents and API keys. Build connectors for the hosts your users choose.
            </p>
          </div>
          {navigationGroups.map(group => (
            <nav key={group.id} aria-label={group.label} className="flex flex-col items-start">
              <h2 className="mb-3 text-sm font-semibold">{group.label}</h2>
              {group.links.map(({ to, label }) => (
                <Link key={to} to={to} className="py-1.5 text-sm text-muted-foreground hover:text-foreground">{label}</Link>
              ))}
            </nav>
          ))}
        </div>
        <div className="mt-10 flex items-center justify-between border-t pt-6 text-xs text-muted-foreground">
          <p>Apache-2.0 © KenJo · {new Date().getFullYear()}</p>
          <a href={REPO_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-2 hover:text-foreground">
            <GithubIcon className="size-4" /> GitHub
          </a>
        </div>
      </div>
    </footer>
  );
}
