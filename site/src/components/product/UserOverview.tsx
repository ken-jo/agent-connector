import { ArrowRight, Box, CodeXml, KeyRound, LockKeyhole, Plug, Sparkle } from "lucide-react";
import { Link } from "react-router-dom";

function ManagerDrawing() {
  return (
    <div className="ac-drawing" aria-hidden="true">
      <div className="ac-hosts">
        {[Sparkle, Box, CodeXml].map((Icon, i) => (
          <div key={i}>
            <Icon size={16} />
            <span>{["Claude Code", "Cursor", "VS Code"][i]}</span>
            <i style={{width: ["82%", "58%", "36%"][i]}} />
          </div>
        ))}
      </div>
    </div>
  );
}

function VaultDrawing() {
  return (
    <div className="ac-drawing" aria-hidden="true">
      <div className="ac-keycard">
        <div><KeyRound size={19} />work-search<LockKeyhole size={15} /></div>
        <div className="ac-mask">•••• •••• •••• ••••</div>
      </div>
    </div>
  );
}

export function UserOverview() {
  return (
    <div className="ac-container">
      <section className="ac-center ac-copy">
        <span className="ac-label ac-ink">For users</span>
        <h1>Manage your agents <em>locally.</em></h1>
        <p>See what’s connected and decide what your agents can use. Both tools run on your computer and work independently.</p>
      </section>
      <div className="ac-tools">
        <Link to="/users/manager">
          <ManagerDrawing />
          <h2>Harness Manager</h2>
          <p>Find a missing MCP server, compare skills and hooks, or check which agent used the most tokens this week.</p>
          <span className="ac-more">Explore Manager <ArrowRight size={16} /></span>
        </Link>
        <Link to="/users/vault">
          <VaultDrawing />
          <h2>Agent Vault</h2>
          <p>Save API keys outside chat, choose which aliases an agent can find and review individual search requests.</p>
          <span className="ac-more">Explore Vault <ArrowRight size={16} /></span>
        </Link>
      </div>
      <section className="ac-connect">
        <Plug aria-hidden="true" className="ac-ink" />
        <div>
          <h2>Want to ask your agent directly?</h2>
          <p>Connect Manager, Vault or both through the Model Context Protocol (MCP).</p>
        </div>
        <Link className="ac-button" to="/users/mcp">Set up MCP <ArrowRight /></Link>
      </section>
    </div>
  );
}
