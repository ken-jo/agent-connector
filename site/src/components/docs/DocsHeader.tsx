import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, Check, ChevronRight, Copy, Link2, Pencil } from "lucide-react";
import { REPO_URL } from "@/data";
import { sectionLabel, tracks, trackSectionIds, type TrackId } from "./docs-data";

const BUILD_DATE_LABEL = new Date(
  `${__DOCS_BUILD_DATE__}T00:00:00`,
).toLocaleDateString("en-US", { year: "numeric", month: "long" });

/**
 * Parse a `?from=<track>/<section>` referrer into a validated back-link target,
 * or null when it is absent / malformed / points into the SAME track (no track
 * boundary was crossed, so no banner). Used to surface a lightweight "you
 * followed a link out of your track into a shared page" banner.
 */
function parseCrossTrackFrom(
  fromParam: string | null,
  currentTrack: TrackId,
): { track: TrackId; section: string } | null {
  if (!fromParam) return null;
  const slash = fromParam.indexOf("/");
  if (slash < 0) return null;
  const track = fromParam.slice(0, slash);
  const section = fromParam.slice(slash + 1);
  if (!Object.prototype.hasOwnProperty.call(trackSectionIds, track)) return null;
  const sourceTrack = track as TrackId;
  if (sourceTrack === currentTrack) return null;
  if (!trackSectionIds[sourceTrack].has(section)) return null;
  return { track: sourceTrack, section };
}

function PageActions() {
  const [message, setMessage] = useState("");
  async function copy(page: boolean) {
    try {
      const article = document.getElementById("dc-article");
      if (!article) return;
      const text = page ? (await import("./page-markdown")).pageMarkdown(article) : window.location.href;
      await navigator.clipboard.writeText(text);
      setMessage(page ? "Page copied" : "Link copied");
    } catch { setMessage("Copy failed"); }
    setTimeout(() => setMessage(""), 2200);
  }
  return <div className="dc-actions">
    <button onClick={() => copy(true)} title="Copy this article as Markdown">
      {message.endsWith("copied") ? <Check size={14}/> : <Copy size={14}/>}
      <span aria-live="polite">{message || "Copy page"}</span>
    </button>
    <button onClick={() => copy(false)} aria-label="Copy link" title="Copy link"><Link2 size={15}/></button>
  </div>;
}

export function DocsHeader({ activeId, track }: { activeId: string; track: TrackId }) {
  const group = tracks[track].groups.find(g => g.items.some(item => item.id === activeId));
  const [params] = useSearchParams();
  const from = parseCrossTrackFrom(params.get("from"), track);
  return <>
    {from && <Link className="dc-return" to={`/docs/${from.track}/${from.section}`}><ArrowLeft size={14}/> Back to {sectionLabel[from.section]}</Link>}
    <div className="dc-heading">
      <nav aria-label="Breadcrumb">
        <Link to="/docs">Docs</Link><ChevronRight size={13}/>
        {group && <Link to={tracks[track].basePath + "/" + group.items[0].id}>{group.title}</Link>}
      </nav>
      <PageActions key={activeId}/>
    </div>
  </>;
}

export function DocsMeta({activeId}: { activeId: string }) {
  const file = activeId === "hooks-guide" ? "HooksGuide" : activeId === "packaging" ? "PackagingGuide" : "DocsContent";
  return <div className="dc-meta">
    <a href={REPO_URL + "/edit/main/site/src/components/docs/" + file + ".tsx"} target="_blank" rel="noreferrer">
      <Pencil size={13}/> Edit on GitHub
    </a>
    <span>Docs updated {BUILD_DATE_LABEL}</span>
  </div>;
}
