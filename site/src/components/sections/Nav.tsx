import { useEffect, useRef, useState } from "react";
import { ChevronDown, Menu, X, type LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GithubIcon } from "@/components/ui/github-icon";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { cn } from "@/lib/utils";
import { REPO_URL } from "@/data";

import { audiences, moreLinks, navigationGroups, referenceLinks } from "./navigation";

const home = { to: "/", label: "Home" };

export function BrandMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
      <path d="M10 13a5 5 0 0 1 10 0v6a5 5 0 0 1-5 5M22 19a5 5 0 0 1-10 0v-6a5 5 0 0 1 5-5" />
    </svg>
  );
}

export function Nav() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState<string | null>(null);
  const header = useRef<HTMLElement>(null);
  const isActive = (to: string) =>
    to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!header.current?.contains(event.target as Node)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      header.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      setOpen(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  function navLink({ to, label, icon: Icon }: typeof home & { icon?: LucideIcon }) {
    return (
      <Link key={to} to={to} aria-current={pathname === to ? "page" : undefined}
        onClick={() => setOpen(null)}
        className={cn("flex items-center gap-2 rounded-md px-3 py-2.5 text-sm transition-colors hover:bg-muted hover:text-foreground",
          (label === "Overview" ? pathname === to : isActive(to)) ? "font-semibold text-foreground" : "text-muted-foreground")}>
        {Icon && <Icon size={16} aria-hidden="true" />}{label}
      </Link>
    );
  }
  return (
    <header ref={header} className="sticky top-0 z-50 w-full border-b border-border/60 bg-background/90 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-4 sm:px-6">
        <Link to={home.to} aria-label="agent-connector home" onClick={() => setOpen(null)}
          className="flex items-center gap-2 text-sm font-semibold tracking-tight sm:text-lg">
          <span className="size-8 rounded-[10px] bg-foreground text-background"><BrandMark /></span>
          agent-connector
        </Link>
        <nav className="hidden items-center gap-1 lg:flex" aria-label="Main">
          {audiences.map(({ id, to, label, links }) => (
            <div key={id} className="relative flex items-center" onBlur={e => {
              if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null);
            }}>
              {navLink({to, label})}
              <button type="button" aria-label={label + " menu"} aria-expanded={open === id}
                aria-controls={id + "-links"} onClick={() => setOpen(open === id ? null : id)}
                className="-ml-2 rounded-md px-1.5 py-3 text-muted-foreground hover:bg-muted">
                <ChevronDown aria-hidden="true" size={14} />
              </button>
              <div id={id + "-links"} hidden={open !== id}
                className="absolute top-full left-0 mt-2 w-52 rounded-xl border bg-popover p-2 shadow-lg">
                {links.map(navLink)}
              </div>
            </div>
          ))}
          {referenceLinks.map(({to, label}) => navLink({to, label}))}
          <div className="relative" onBlur={e => {
            if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null);
          }}>
            <button type="button" aria-expanded={open === "resources"} aria-controls="resource-links"
              onClick={() => setOpen(open === "resources" ? null : "resources")}
              className="flex items-center gap-1 rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground">
              Resources <ChevronDown aria-hidden="true" size={14} />
            </button>
            <div id="resource-links" hidden={open !== "resources"}
              className="absolute top-full left-0 mt-2 w-52 rounded-xl border bg-popover p-2 shadow-lg">
              {moreLinks.map(navLink)}
            </div>
          </div>
        </nav>
        <div className="flex items-center gap-1 sm:gap-2">
          <ThemeToggle />
          <Button asChild variant="outline" size="sm" className="gap-2 max-sm:px-2">
            <a href={REPO_URL} aria-label="GitHub" target="_blank" rel="noreferrer noopener">
              <GithubIcon className="size-4" />
              <span className="hidden sm:inline">GitHub</span>
            </a>
          </Button>
          <button type="button" aria-label="Navigation" aria-controls="mobile-links"
            aria-expanded={open === "mobile"} className="rounded-md p-2 lg:hidden"
            onClick={() => setOpen(open === "mobile" ? null : "mobile")}>
            {open === "mobile" ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>
      <nav id="mobile-links" hidden={open !== "mobile"} aria-label="Mobile"
        className="absolute top-full inset-x-0 max-h-[calc(100dvh-4rem)] overflow-auto border-b bg-background p-3 shadow-md lg:hidden">
        {navLink(home)}
        {navigationGroups.map(group => (
          <div key={group.id} className="mt-2 border-t pt-3">
            <p className="px-3 pb-1 text-xs font-semibold">{group.label}</p>
            {group.links.map(navLink)}
          </div>
        ))}
      </nav>
    </header>
  );
}
