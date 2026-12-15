import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { DocsNav } from "./DocsNav";
import { DocsSidebar } from "./DocsSidebar";
import { DocsHeader, DocsMeta } from "./DocsHeader";
import { DocsPager } from "./DocsPager";
import { OnThisPage, usePageOutline } from "./OnThisPage";
import type { TrackId } from "./docs-data";

export function DocsLayout({ children, activeId, track }: {
  children: ReactNode; activeId: string; track: TrackId;
}) {
  const outline = usePageOutline("dc-article", activeId);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => dialog.current?.close();
  return (
    <div className="dc">
      <DocsNav track={track} openMenu={() => dialog.current?.showModal()} />
      <div className="dc-width dc-grid">
        <aside className="dc-left">
          <DocsSidebar activeId={activeId} track={track} key={track} />
        </aside>
        <main data-prerender="docs" id="docs-content" tabIndex={-1} className="dc-main">
          <DocsHeader activeId={activeId} track={track} />
          <OnThisPage {...outline} sectionId={activeId} mobile />
          <article id="dc-article" className="dc-article" key={activeId}>{children}</article>
          <DocsMeta activeId={activeId} />
          <DocsPager activeId={activeId} track={track} />
        </main>
        <aside className="dc-right">
          <OnThisPage {...outline} sectionId={activeId} />
        </aside>
      </div>
      <dialog ref={dialog} aria-label="Browse documentation" className="dc-sheet"
        onClick={event => { if (event.target === dialog.current) close(); }}>
        <div>
          <div className="dc-sheet-title">Documentation<button aria-label="Close menu" onClick={close}><X size={20}/></button></div>
          <DocsSidebar activeId={activeId} track={track} onNavigate={close} key={track}/>
        </div>
      </dialog>
    </div>
  );
}
