import { Callout as MintCallout } from "@mintlify/components";
import { Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Small set of typographic primitives for docs sections. They give us anchored,
 * scroll-spy-friendly headings and consistent spacing without depending on the
 * @tailwindcss/typography reset for structural elements (we still wrap free-form
 * copy in <Prose> where useful).
 */

/**
 * A subtle, hover-revealed `#` deep-link affordance shown beside a heading.
 * The parent heading must carry the `group` class. Clicking it updates the URL
 * hash so the heading is shareable; the browser handles the scroll (every
 * heading sets `scroll-mt-24` so it lands clear of the sticky nav).
 */
function HeadingAnchor({ id }: { id: string }) {
  return (
    <a
      href={`#${id}`}
      aria-label="Link to this section"
      tabIndex={-1}
      className="ml-2 inline-flex select-none text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
    >
      #
    </a>
  );
}

/** A top-level docs section wrapper with a scroll anchor + heading. */
export function DocSection({
  id,
  title,
  children,
}: {
  id: string;
  eyebrow?: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="dc-section">
      <h1>{title}</h1>
      <div className="dc-body">{children}</div>
    </section>
  );
}

/** A second-level heading inside a section (also a scroll/TOC anchor). */
export function H3({
  id,
  children,
}: {
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <h3
      id={id}
      className="group mt-10 flex scroll-mt-24 items-center text-lg font-semibold tracking-tight text-foreground"
    >
      {id ? (
        <>
          <a href={`#${id}`} className="hover:underline">
            {children}
          </a>
          <HeadingAnchor id={id} />
        </>
      ) : (
        children
      )}
    </h3>
  );
}

export function H4({
  id,
  children,
}: {
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <h4
      id={id}
      className="group mt-6 scroll-mt-24 text-sm font-semibold uppercase tracking-wide text-muted-foreground"
    >
      {id ? (
        <>
          <a href={`#${id}`} className="hover:underline">
            {children}
          </a>
          <HeadingAnchor id={id} />
        </>
      ) : (
        children
      )}
    </h4>
  );
}

export function Lead({ children }: { children: React.ReactNode }) {
  return (
    <p className="dc-lead">
      {children}
    </p>
  );
}

export function P({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("mt-4 leading-relaxed text-foreground/90", className)}>
      {children}
    </p>
  );
}

/** Inline mono token for use inside prose copy. */
export function C({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded border border-border bg-muted/50 px-1 py-0.5 font-mono text-[0.82em] text-foreground">
      {children}
    </code>
  );
}

/** A simple bulleted list. */
export function List({ children }: { children: React.ReactNode }) {
  return (
    <ul className="mt-4 space-y-2 text-foreground/90 marker:text-muted-foreground">
      {children}
    </ul>
  );
}

export function LI({ children }: { children: React.ReactNode }) {
  return <li className="ml-5 list-disc leading-relaxed">{children}</li>;
}

/** Callout box for notes / warnings. */
export function Callout({
  tone = "note",
  title,
  children,
}: {
  tone?: "note" | "warn";
  title?: string;
  children: React.ReactNode;
}) {
  const warn = tone === "warn";
  return <MintCallout title={title} variant={warn ? "warning" : "note"}
    icon={warn ? <TriangleAlert size={18}/> : <Info size={18}/>}
    className={warn ? "dc-callout dc-warning" : "dc-callout"}>
    {children}
  </MintCallout>;
}
