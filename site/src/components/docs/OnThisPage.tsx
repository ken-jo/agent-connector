import { useEffect, useRef, useState } from "react";
import { ChevronDown, List, ArrowUp } from "lucide-react";
import { useScrollSpy } from "./use-scroll-spy";

export function usePageOutline(containerId: string, sectionId: string) {
  const [entries, setEntries] = useState<{id: string; label: string}[]>([]);
  useEffect(() => {
    const root = document.getElementById(containerId);
    if (!root) return;
    const update = () => {
      const next = [...root.querySelectorAll<HTMLElement>("h3[id]")].map(el => ({
        id: el.id, label: (el.querySelector("a") ?? el).textContent?.trim() || el.id,
      }));
      setEntries(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
    };
    update();
    const observer = new MutationObserver(records => {
      // Ignore code highlighting and copy feedback inside the article.
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches("h3[id]") || node.querySelector("h3[id]"))
      ))) update();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [containerId, sectionId]);
  const active = useScrollSpy(entries.map(e => e.id).join(" "));
  return { entries, active };
}

export function OnThisPage({ entries, active, sectionId, mobile = false }:
  ReturnType<typeof usePageOutline> & { sectionId: string; mobile?: boolean }
) {
  const menu = useRef<HTMLDetailsElement>(null);
  if (!entries.length) return null;
  const links = entries.map(({ id, label }) => <a key={id} href={"#" + id}
    aria-current={active === id ? "location" : undefined}
    onClick={() => { if (menu.current) menu.current.open = false; }}>{label}</a>);
  const title = <><List size={16} /> On this page</>;
  if (mobile) return <details className="dc-jump" ref={menu} key={sectionId}>
    <summary>{title}<ChevronDown size={15}/></summary>
    <nav aria-label="On this page">{links}</nav>
  </details>;
  return <nav aria-label="On this page" className="dc-toc">
    <strong>{title}</strong>{links}
    <a className="dc-top" href={"#" + sectionId}><ArrowUp size={14}/> Back to top</a>
  </nav>;
}
