import { useEffect, type ComponentPropsWithoutRef } from "react";
import { Link } from "react-router-dom";
import { Card } from "@mintlify/components";
import { ArrowRight, BookOpen, Boxes, ChartNoAxesColumn, CodeXml, Laptop, Monitor, Plug, ShieldCheck, SquareTerminal } from "lucide-react";
import { DocsNav } from "./DocsNav";
import { DEFAULT_DESCRIPTION, setMetaDescription } from "./meta";

function DocumentLink({ href, ...props }: ComponentPropsWithoutRef<"a">) {
  return <Link to={href ?? "/docs"} {...props} />;
}

/** Exploded view of a connector, its adapter layer and the host ports. */
function ConnectorFigure() {
  const face = "M-104 -6 Q-112 0 -104 6 L-10 58 Q0 64 10 58 L104 6 Q112 0 104 -6 L10 -58 Q0 -64 -10 -58Z";
  return <svg className="dc-figure" viewBox="0 0 540 282" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="dc-face" x2="1" y2="1">
        <stop stopColor="#e5d7ff"/><stop offset=".36" stopColor="#b899ff"/><stop offset="1" stopColor="#7041d6"/>
      </linearGradient>
      <linearGradient id="dc-edge">
        <stop stopColor="#8960dc"/><stop offset=".48" stopColor="#6034bd"/><stop offset=".52" stopColor="#4d2b9c"/><stop offset="1" stopColor="#8e62e5"/>
      </linearGradient>
      <pattern id="dc-dots" width="24" height="14" patternUnits="userSpaceOnUse">
        <path d="M0 7 12 0 24 7 12 14Z" stroke="currentColor" strokeOpacity=".16" strokeWidth=".6"/>
        <circle cx="12" r="1" fill="currentColor"/>
      </pattern>
      <radialGradient id="dc-fade"><stop stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/></radialGradient>
      <mask id="dc-mask"><ellipse cx="265" cy="141" rx="277" ry="195" fill="url(#dc-fade)"/></mask>
    </defs>
    <g mask="url(#dc-mask)"><path fill="url(#dc-dots)" d="M0 0h540v282H0z"/></g>
    <g transform="translate(278,161)">
      {[-1,1].map(side => <g key={side} transform={`scale(${side} 1)`} stroke="currentColor" strokeWidth="1.2">
        <path d="M70 -16 140 -56H176L221 -82M92 0 158 -38 215 -5M54 36 134 81H188M76 24 144 62 199 30" strokeLinecap="round"/>
        {[[221,-82],[215,-5],[188,81],[199,30]].map(([x,y]) =>
          <g key={x} transform={`translate(${x} ${y})`}><circle r="5" fill="var(--dc-page)"/><circle r="2" fill="currentColor"/></g>)}
      </g>)}
      <path d={face} transform="translate(0 35) scale(1.25)" stroke="currentColor" strokeDasharray="4 4" opacity=".7"/>
      {[23,-12,-49].map((y,n) => <g key={n} transform={`translate(0 ${y})`}>
        <path d="M-108 0v12q0 4 6 7l92 52q10 6 20 0l92-52q6-3 6-7V0" fill="url(#dc-edge)" stroke="#ae8ff9"/>
        <path d={face} fill={n===2 ? "url(#dc-face)" : "var(--dc-plate)"} stroke="#ddcaff" strokeWidth="1.4"/>
        <path d={face} transform="scale(.89)" stroke="#faf5ff" strokeOpacity=".6"/>
        <path d="m19 59 31-17" stroke="#d4baff" strokeWidth="2.5" strokeLinecap="round" />
        {[0,1,2].map(i=><circle key={i} cx={-84+i*7} cy={22+i*4} r="1.9" fill="#f6edff"/>)}
      </g>)}
      <g transform="translate(0 -50) scale(1 .58) rotate(-32)" stroke="white" strokeLinecap="round" strokeWidth="8">
        <path d="M-20-9a16 16 0 0 1 32 0v18a16 16 0 0 1-16 16M20 9a16 16 0 0 1-32 0V-9a16 16 0 0 1 16-16" transform="scale(1.38)"/>
      </g>
      <path d="M0 -115v-34M-108 -49v69M108 -49v69" stroke="currentColor" strokeDasharray="3 4"/>
    </g>
  </svg>;
}

const paths = [
  { title: "User guides", href: "/docs/user", icon: Laptop, text: "Manage MCP servers, store API keys and check usage on your computer." },
  { title: "Developer SDK", href: "/docs/dev", icon: CodeXml, text: "Build a connector, configure hooks and distribute it across agent hosts." },
  { title: "Tutorials", href: "/docs/guides", icon: BookOpen, text: "Learn MCP from the ground up and connect your first working server." },
];
const shortcuts = [
  { title: "Configure Harness Manager", id: "user/manager", icon: Monitor },
  { title: "Define a connector", id: "dev/define-connector", icon: Boxes },
  { title: "Share a key with Agent Vault", id: "user/vault#vault-details", icon: ShieldCheck },
  { title: "Explore CLI commands", id: "dev/cli", icon: SquareTerminal },
  { title: "Understand token usage", id: "user/usage", icon: ChartNoAxesColumn },
  { title: "Connect your first host", id: "guides/connect-first-host", icon: Plug },
];
export function DocsChooser() {
  useEffect(() => {
    document.title = "Docs — agent-connector";
    setMetaDescription(DEFAULT_DESCRIPTION);
    window.scrollTo({ top: 0 });
  }, []);
  return <div className="dc">
    <DocsNav />
    <main className="dc-home" id="docs-content" tabIndex={-1}>
      <section className="dc-intro">
        <div>
          <h1>Documentation</h1>
          <p>Set up your local agents or build an integration that works across hosts.</p>
          <Link to="/docs/guides/mcp-beginner">New to MCP? Start here <ArrowRight size={16}/></Link>
        </div>
        <ConnectorFigure />
      </section>
      <div className="dc-cards">
        {paths.map(({title, icon: Icon, href, text}) =>
          <Card key={href} as={DocumentLink} title={title} href={href} icon={<Icon size={22}/>} arrow className="dc-card">{text}</Card>)}
      </div>
      <section className="dc-shortcuts">
        <h2>Quick links</h2>
        <div>{shortcuts.map(({title, id, icon: Icon}) => <Link to={"/docs/" + id} key={id}>
          <Icon size={18}/>{title}<ArrowRight size={16}/>
        </Link>)}</div>
      </section>
    </main>
  </div>;
}
