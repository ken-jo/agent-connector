import { Link } from "react-router-dom";
import { ArrowUpRight, BookOpen, CodeXml, Compass, Laptop, Menu } from "lucide-react";
import { BrandMark } from "@/components/sections/Nav";
import { GithubIcon } from "@/components/ui/github-icon";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { SkipLink } from "@/components/ui/skip-link";
import { REPO_URL } from "@/data";
import { releaseStatus } from "@/release-status.generated";
import { DocsSearchButton, DocsSearchDialog, useDocsSearch } from "./DocsSearch";
import type { TrackId } from "./docs-data";

const tabs = [
  { id: "home", label: "Overview", icon: Compass, to: "/docs" },
  { id: "user", label: "User guides", icon: Laptop, to: "/docs/user" },
  { id: "dev", label: "Developer SDK", icon: CodeXml, to: "/docs/dev" },
  { id: "guides", label: "Tutorials", icon: BookOpen, to: "/docs/guides" },
] as const;

export function DocsNav({ track, openMenu }: { track?: TrackId; openMenu?: () => void }) {
  const { open, setOpen } = useDocsSearch();
  return <>
    <SkipLink targetId="docs-content" />
    <header className="dc-nav">
      <div className="dc-width dc-bar">
        <div className="dc-identity">
          {openMenu && <button className="dc-menu" aria-label="Browse documentation" aria-haspopup="dialog" onClick={openMenu}><Menu size={19}/></button>}
          <Link to="/" className="dc-brand"><span><BrandMark /></span>agent-connector</Link>
          <Link to="/docs" className="dc-word">Docs</Link>
        </div>
        <DocsSearchButton onClick={() => setOpen(true)} className="dc-search"/>
        <div className="dc-links">
          <Link to="/coverage">Host coverage <ArrowUpRight size={14}/></Link>
          <a href={REPO_URL} target="_blank" rel="noreferrer" aria-label="GitHub repository"><GithubIcon className="size-[19px]"/></a>
          <ThemeToggle />
        </div>
      </div>
      <div className="dc-width dc-navrow">
        <nav aria-label="Documentation" className="dc-tabs">
          {tabs.map(({ id, label, icon: Icon, to }) =>
            <Link key={id} to={to} aria-current={id === (track ?? "home") ? "page" : undefined}>
              <Icon size={16} aria-hidden="true"/>{label}
            </Link>)}
        </nav>
        {releaseStatus.githubLatest && <a className="dc-release" href={releaseStatus.githubReleaseUrl ?? REPO_URL + "/releases"} target="_blank" rel="noreferrer">
          {releaseStatus.githubLatest} <span>Release notes</span> <ArrowUpRight size={13}/>
        </a>}
      </div>
    </header>
    <DocsSearchDialog open={open} onOpenChange={setOpen} />
  </>;
}
