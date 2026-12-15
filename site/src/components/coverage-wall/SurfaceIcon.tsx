import {
  BookOpen, Brain, Network, PanelBottom, Plug, SquareTerminal, Users, Zap,
  type LucideIcon,
} from "lucide-react";
import type { GeneratedSurfaceKey } from "@/adapter-capabilities.generated";

const icons: Record<GeneratedSurfaceKey, LucideIcon> = {
  mcp: Plug,
  hooks: Network,
  commands: SquareTerminal,
  skills: BookOpen,
  subagents: Users,
  memory: Brain,
  statusline: PanelBottom,
  actions: Zap,
};

export function SurfaceIcon({ name, size = 14 }: { name: GeneratedSurfaceKey; size?: number }) {
  const Icon = icons[name];
  return <Icon aria-hidden="true" size={size} strokeWidth={1.8} className="shrink-0" />;
}
