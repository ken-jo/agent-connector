import { Property } from "@mintlify/components";
import { cn } from "@/lib/utils";
import type { FieldRow } from "./docs-data";

/* ------------------------------------------------------------------ */
/* Generic table shell — styled to match the neutral theme            */
/* ------------------------------------------------------------------ */

export function DocsTable({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "docs-table-shell not-prose overflow-x-auto rounded-xl border border-border bg-card/40 shadow-sm",
        className,
      )}
    >
      <table className="w-full border-collapse text-left text-sm">
        {children}
      </table>
    </div>
  );
}

export function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="border-b border-border bg-muted/40 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </th>
  );
}

export function Td({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <td
      className={cn(
        "border-b border-border/60 px-4 py-3 align-top text-foreground/90",
        className,
      )}
    >
      {children}
    </td>
  );
}

/** A monospace token for types / paths / defaults. */
export function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[0.78rem] text-foreground/90">
      {children}
    </code>
  );
}

/* ------------------------------------------------------------------ */
/* Field table — name / type / default / notes                        */
/* ------------------------------------------------------------------ */

export function FieldTable({ rows, prefix }: { rows: FieldRow[]; prefix: string }) {
  return <div className="dc-fields">
    {rows.map(row => <Property
      key={row.name}
      id={prefix + "-" + row.name.replace(/[^a-zA-Z0-9_-]+/g, "-")}
      name={row.name}
      type={row.type}
      className="dc-field"
      required={row.required}
      navigateToHeaderAriaLabel={"Link to " + row.name}
    >
      {row.notes.split(/(`[^`]+`)/g).map((part, i) =>
        i % 2 ? <code key={i}>{part.slice(1, -1)}</code> : part
      )}
      {row.default && <div className="dc-default">Default <code>{row.default}</code></div>}
    </Property>)}
  </div>;
}
