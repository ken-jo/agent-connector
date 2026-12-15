import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowUpRight, Blocks, BookOpen, Box, Braces, ChartNoAxesColumn, ChevronDown, CircleHelp,
  CodeXml, Compass, FileCode2, Fingerprint, Gauge, Layers, Library, Monitor, Plug, Puzzle, Rocket,
  Server, ShieldCheck, SquareTerminal, Waypoints, Wrench, type LucideIcon,
} from "lucide-react";
import { tracks, type TrackId } from "./docs-data";

const icons: Record<string, LucideIcon> = {
  overview: Compass, manager: Monitor, vault: ShieldCheck, usage: ChartNoAxesColumn,
  "coverage-confidence": Gauge, introduction: BookOpen, installation: Box, sdk: Braces,
  "quick-start": Rocket, "embed-cli": SquareTerminal, "define-connector": CodeXml,
  server: Server, hooks: Waypoints, surfaces: Layers, packaging: Blocks, privacy: Fingerprint,
  "telemetry-overview": Gauge, "telemetry-surfaces": Layers, leaderboards: ChartNoAxesColumn,
  cli: SquareTerminal, platforms: Monitor, "hooks-guide": BookOpen, "add-a-platform": Plug,
  "operating-model": Wrench, troubleshooting: CircleHelp, "mcp-beginner": BookOpen,
  "publish-mcp-server": Rocket, "beginner-demo-lab": SquareTerminal, "first-mcp-server": Server,
  "connect-first-host": Plug, "first-connector-surfaces": Layers, "operate-connector": Wrench,
  "ucp-mcp-server": Box, "connector-concepts": Library, "agent-architectures": Blocks,
  "host-hooks": Waypoints, "hud-statusline": SquareTerminal, "actions-guide": Puzzle,
  "special-surfaces": FileCode2,
};
const labels: Record<string, string> = {
  surfaces: "Connector surfaces", "embed-cli": "Branded CLI", "hooks-guide": "Cross-platform hooks",
  "mcp-beginner": "MCP fundamentals", "publish-mcp-server": "Publish an MCP server",
  "operate-connector": "Maintain a connector", "special-surfaces": "Skills, commands & memory",
  "ucp-mcp-server": "Commerce MCP tutorial", "telemetry-surfaces": "Five surfaces",
  overview: "Quick start", vault: "Agent Vault", manager: "Harness Manager",
};
const storageKey = (track: TrackId) => "agent-connector.docs.collapsed-groups." + track;
function readCollapsed(track: TrackId) {
  if (typeof window === "undefined") return new Set<string>();
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(track)) ?? "[]");
    if (Array.isArray(list)) return new Set<string>(list);
  } catch { /* Storage may be unavailable. */ }
  return new Set<string>();
}

export function DocsSidebar({ activeId, track, onNavigate }: {
  activeId: string; track: TrackId; onNavigate?: () => void;
}) {
  const groups = tracks[track].groups;
  const current = groups.find(group => group.items.some(i => i.id === activeId))?.title;
  const [collapsed, setCollapsed] = useState(() => readCollapsed(track));
  const active = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (current) setCollapsed(old => {
      const next = new Set(old);
      next.delete(current);
      return next;
    });
  }, [activeId, current]);
  useEffect(() => {
    const el = active.current;
    const panel = el?.closest(".dc-left");
    if (!el || !panel) return;
    const top = el.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    if (top < 12 || top > panel.clientHeight - 50) panel.scrollTop += top - panel.clientHeight / 3;
  }, [activeId, collapsed]);
  function toggle(title: string) {
    const next = new Set(collapsed);
    if (next.has(title)) next.delete(title);
    else next.add(title);
    setCollapsed(next);
    try { localStorage.setItem(storageKey(track), JSON.stringify([...next])); } catch { /* optional */ }
  }
  return <nav aria-label="Docs sections" className="dc-side">
    {groups.map(group => <div key={group.title}>
      <button className="flex items-start text-[0.78rem]" aria-expanded={!collapsed.has(group.title)}
        onClick={() => toggle(group.title)}>
        <span className="min-w-0 flex-1 text-left">{group.title}</span><ChevronDown size={14}/>
      </button>
      {!collapsed.has(group.title) && group.items.map(({id, label}) => {
        const Icon = icons[id] ?? BookOpen;
        return <Link key={id} to={"/docs/" + track + "/" + id} onClick={onNavigate}
          className="text-[0.82rem] leading-5" ref={activeId === id ? active : undefined}
          aria-current={activeId === id ? "page" : undefined}>
          <Icon size={16} aria-hidden="true"/>{labels[id] ?? label}
        </Link>;
      })}
    </div>)}
    <div className="dc-related">
      <span className="text-[0.68rem]">Resources</span>
      <Link to="/coverage" onClick={onNavigate}><Monitor size={16}/>Host coverage<ArrowUpRight size={13}/></Link>
      <Link to="/wizard" onClick={onNavigate}><Puzzle size={16}/>Connector wizard<ArrowUpRight size={13}/></Link>
    </div>
  </nav>;
}
