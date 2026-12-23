import { localLaunch } from "@/local-launch";
import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, ChevronRight, Monitor, Terminal, WandSparkles } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { setMetaDescription } from "@/components/docs/meta";
import { featuredPlatforms } from "@/featured-hosts";
import { Nav } from "@/components/sections/Nav";
import { Footer } from "@/components/sections/Footer";
import { SkipLink } from "@/components/ui/skip-link";
import { CopyButton } from "@/components/ui/copy-button";
import { REPO_URL } from "@/data";
import { productRoutes, type ProductRoute } from "@/product-routes";
import { UserOverview } from "./UserOverview";
import { VaultPreview } from "./VaultPreview";
import { HostPreview } from "./HostPreview";

function Command({ value }: { value: string }) {
  return (
    <div className="ac-command">
      <Terminal size={16} aria-hidden="true" />
      <code>{value}</code>
      <CopyButton value={value} label={`Copy command ${value}`} />
    </div>
  );
}

function Breadcrumb({ title }: { title: string }) {
  return (
    <nav className="ac-crumb ac-label" aria-label="Breadcrumb">
      <Link to="/users">For users</Link>
      <ChevronRight size={14} aria-hidden="true" />
      <span aria-current="page">{title}</span>
    </nav>
  );
}

function BuildCommands() {
  return <><Command value="npm ci" /><Command value="npm run build" /></>;
}

function LaunchApp({ command }: { command: "manager" | "vault" }) {
  const [terminal, setTerminal] = useState(false);
  const vault = command === "vault";
  return (
    <section className="ac-launch" id="start">
      <div>
        <span className="ac-label ac-ink">Run locally</span>
        <h2>{vault ? "Start Agent Vault" : "Start Harness Manager"}</h2>
        <p>Run this command in your own terminal with Node.js and npm installed. On first use, npm may ask to download Agent Connector.</p>
        <div className="flex flex-wrap gap-x-5">
          <a className="ac-more" href={REPO_URL}>Get the source <ArrowUpRight aria-hidden="true" size={16} /></a>
          {vault ? <Link className="ac-more" to="/docs/user/vault">Vault guide →</Link>
            : <Link className="ac-more" to="/docs/user/manager">Manager guide →</Link>}
        </div>
      </div>
      <div>
        {vault && <div className="ac-picks" role="group" aria-label="Vault input method">
          <button type="button" aria-pressed={!terminal} onClick={() => setTerminal(false)}>Local window</button>
          <button type="button" aria-pressed={terminal} onClick={() => setTerminal(true)}>Private terminal</button>
        </div>}
        <Command value={localLaunch(terminal ? "vault add work-api" : command)} />
        <p className="ac-caption">{terminal
          ? "Replace work-api with a public alias. This saves a generic key. Type the value only at the hidden prompt in your own terminal."
          : "Keep the process running while the local window is open. Press Ctrl+C to stop it."}</p>
      </div>
    </section>
  );
}

interface Step {
  title: string;
  body: string;
  to?: string;
  link?: string;
}
function Steps({ items }: { items: Step[] }) {
  return (
    <ol className="ac-steps">
      {items.map(({ title, body, to, link }, i) => (
        <li key={title}>
          <span className="ac-label ac-ink">0{i+1}</span>
          <h2>{title}</h2>
          <p>{body}</p>
          {to && <Link className="ac-more" to={to}>{link} <ArrowRight size={15} aria-hidden="true" /></Link>}
        </li>
      ))}
    </ol>
  );
}

const views = {
  "MCP servers": {
    rows: [["Cursor", "acme-db", "Configured"], ["VS Code", "acme-db", "Missing"], ["Claude Code", "docs", "Configured"]],
    note: "Registration is visible in the settings file. Live tool calls still need verification.",
  },
  Skills: {
    rows: [["Cursor", "release-notes", "Installed"], ["Claude Code", "release-notes", "Installed"], ["Claude Desktop", "release-notes", "Manual import"]],
    note: "A skill exported for manual import may still need to be added inside the app.",
  },
  Usage: {
    rows: [["Claude Code", "Reported", "42,081 tokens"], ["Codex CLI", "Reported", "28,321 tokens"], ["Warp", "Cache", "Needs sync"]],
    note: "Seven days of sample conversation totals. An unavailable source has no measured total.",
  },
};

function Manager() {
  const [view, setView] = useState<keyof typeof views>("MCP servers");
  const sample = views[view];
  return (
    <>
      <section className="ac-container ac-user-head">
        <div className="ac-copy">
          <Breadcrumb title="Harness Manager" />
          <h1>See what’s<br /> <em>connected.</em></h1>
          <p>Compare tools across hosts, enable or disable supported MCP servers and review token usage in Harness Manager.</p>
          <div className="ac-actions">
            <a className="ac-button primary" href="#start">Start locally <ArrowRight aria-hidden="true" /></a>
            <Link className="ac-button" to="/users/mcp">Set up Manager MCP</Link>
          </div>
        </div>
        <div className="ac-window">
          <div className="ac-bar"><strong><Monitor size={16} /> Harness Manager</strong><span className="ac-label">Sample data</span></div>
          <div className="ac-picks" role="group" aria-label="Sample data">
            {(Object.keys(views) as (keyof typeof views)[]).map(v => (
              <button type="button" key={v} onClick={() => setView(v)} aria-pressed={v === view}>{v}</button>
            ))}
          </div>
          <div aria-live="polite">
            <table aria-label={view}><thead><tr>
              <th>Host</th><th>{view === "Usage" ? "Source" : "Name"}</th><th>{view === "Usage" ? "Last 7 days" : "Status"}</th>
            </tr></thead><tbody>{sample.rows.map(([name, item, status]) => (
              <tr key={name}><th scope="row">{name}</th><td>{item}</td>
                <td data-attention={["Missing", "Needs sync", "Manual import"].includes(status)}>{status}</td>
              </tr>
            ))}</tbody></table>
            <p className="ac-caption">{sample.note}</p>
          </div>
        </div>
      </section>
      <div className="ac-container">
        <Steps items={[
          { title: "Compare hosts", body: "Compare servers, skills and hooks. Review the host, scope and proposed change before switching a server on or off.", to: "/coverage", link: "Compare support" },
          { title: "Check usage", body: "Compare conversation totals by host and model. Sources vary by host, and some require a previously synced local cache.", to: "/docs/user/usage", link: "Read the usage guide" },
          { title: "Ask your agent", body: "Use the read-only Manager MCP to ask which servers are registered, what needs attention or how usage compares.", to: "/users/mcp", link: "Connect Manager" },
        ]} />
        <LaunchApp command="manager" />
      </div>
    </>
  );
}

function Vault() {
  return (
    <div className="ac-container">
      <section className="ac-user-head">
        <div className="ac-copy">
          <Breadcrumb title="Agent Vault" />
          <h1>Keep API keys<br /><em>out of chat.</em></h1>
          <p>Save keys on your computer. Agents run their own commands with them, and the key itself stays out of the conversation.</p>
          <div className="ac-actions">
            <a className="ac-button primary" href="#start">Start locally <ArrowRight aria-hidden="true" /></a>
            <Link className="ac-button" to="/users/mcp?server=vault">Set up Vault MCP</Link>
          </div>
        </div>
        <VaultPreview />
      </section>
      <Steps items={[
        { title: "Store privately", body: "Enter the key in a local masked field or a private terminal. Vault stores it in macOS Keychain, Linux Secret Service or Windows Credential Manager.", to: "/docs/user/vault#vault-terminal", link: "Terminal input" },
        { title: "Allow a key once per session", body: "The first time a session uses a key, you see the program and command. Later commands do not ask. You can limit a key to programs such as psql.", to: "/docs/user/vault#vault-run", link: "Run commands" },
        { title: "Review API requests", body: "Use an API key with any HTTPS service you approve. Check the exact request in your local browser, or allow GET requests for the session. Writes always need a review. Approval expires after five minutes. Activity shows what was done.", to: "/docs/user/vault#vault-approvals", link: "How approval works" },
      ]} />
      <LaunchApp command="vault" />
    </div>
  );
}

function Mcp() {
  const [params, setParams] = useSearchParams();
  const vault = params.get("server") === "vault";
  const server = vault ? "vault" : "manager";
  const name = vault ? "Vault" : "Harness Manager";
  const install = `node dist/cli.js install --connector ./connectors/agent-${server}.mjs --targets cursor --scope user`;
  const config = JSON.stringify({ mcpServers: { ["agent-" + server]: { command: "node", args: ["/absolute/path/to/agent-connector/dist/cli.js", server + "-mcp"] } } }, null, 2);
  return (
    <div className="ac-container">
      <section className="ac-center ac-copy">
        <Breadcrumb title="MCP setup" />
        <h1>Connect <em>{name}.</em></h1>
        <p>Choose a local MCP server to set up in Cursor. Each has its own permissions and works independently.</p>
        <div className="ac-picks" role="group" aria-label="Choose a server">
          <button type="button" aria-pressed={!vault} onClick={() => setParams({})}>Harness Manager</button>
          <button type="button" aria-pressed={vault} onClick={() => setParams({server: "vault"})}>Agent Vault</button>
        </div>
      </section>
      <div className="ac-mcp">
        <div className="ac-example" aria-live="polite">
          <strong>{vault ? "Private key requests" : "Read-only workspace summaries"}</strong>
          <p>{vault
            ? "Your agent can request a save, find aliases, run commands with a key you allow and request an API call. Use the local browser window opened by this session to answer."
            : "Your agent can inspect tool names, configuration issues and usage totals. Manager has no access to Vault entries."}</p>
        </div>
        <h2>1. Build once</h2>
        <p>From the root of your <a href={REPO_URL}>source checkout</a>, run these commands if you haven’t built it yet.</p>
        <BuildCommands />
        <h2>2. Install {name} MCP</h2>
        <p>Preview changes to Cursor’s user settings with the first command. Run the second to install. Keep your checkout in place.</p>
        <Command value={install + " --dry-run"} />
        <Command value={install} />
        <details>
          <summary>Prefer manual setup?</summary>
          <p>Skip the install commands. Replace the example path with the absolute path to your build and merge the entry into your existing mcpServers object.</p>
          <div className="ac-code">
            <div>~/.cursor/mcp.json <CopyButton className="ml-auto" label="Copy sample settings" value={config} /></div>
            <pre>{config}</pre>
          </div>
        </details>
        <h2>3. Restart Cursor and ask</h2>
        <blockquote className="ac-example">{vault ? "“Which Vault aliases have I shared with this session?”" : "“Which MCP servers are configured in Cursor?”"}</blockquote>
        <details>
          <summary>Disconnect {name} MCP</summary>
          <p>For a CLI installation, run the command below. For manual setup, remove just the agent-{server} entry. Restart Cursor.{vault && " Stored keys remain in Vault."}</p>
          <Command value={`node dist/cli.js uninstall --connector-id agent-${server} --targets cursor --scope user`} />
        </details>
        <Link className="ac-more" to={"/docs/user/" + server}>Read the {name} guide <ArrowRight size={15} /></Link>
      </div>
    </div>
  );
}

function Developers() {
  return (
    <>
      <section className="ac-grid">
        <div className="ac-container">
          <div className="ac-center ac-copy">
            <Link className="ac-label ac-ink" to="/coverage">TypeScript SDK / {featuredPlatforms.length} featured hosts ↗</Link>
            <h1>One definition. <em>Native configs.</em></h1>
            <p>Define your MCP server once in TypeScript. Choose a host below to preview the settings your package will install.</p>
            <div className="ac-actions">
              <Link className="ac-button primary" to="/wizard"><WandSparkles aria-hidden="true" />Create a connector</Link>
              <Link className="ac-button" to="/docs/dev">SDK reference <ArrowRight aria-hidden="true" /></Link>
            </div>
          </div>
          <HostPreview developer />
        </div>
      </section>
      <div className="ac-container">
        <Steps items={[
          { title: "Build your package", body: "Add the SDK to your MCP package, declare your server and include the hooks or skills your tools need.", to: "/docs/dev/quick-start", link: "Read the quick start" },
          { title: "Choose distribution", body: "Give users your own install command or generate a host marketplace package. Check supported formats and manual steps.", to: "/docs/dev/packaging", link: "Explore packaging" },
          { title: "Verify the result", body: "Check installation and removal in an isolated project. Test a real tool call before promising runtime support.", to: "/docs/guides/operate-connector", link: "Run diagnostics" },
        ]} />
        <section className="ac-launch">
          <div><span className="ac-label ac-ink">Developer tools</span><h2>Add the SDK</h2>
            <Command value="npm install @ken-jo/agent-connector" />
          </div>
          <div><h2>Measure tool usage</h2>
            <p>Use per-tool telemetry for wrapped stdio servers. For conversation totals across your own hosts, open <Link to="/users/manager">Harness Manager</Link>.</p>
            <Link className="ac-more" to="/telemetry">Explore telemetry <ArrowRight size={15} /></Link>
          </div>
        </section>
      </div>
    </>
  );
}

const pages = { "/users": UserOverview, "/users/manager": Manager, "/users/vault": Vault, "/users/mcp": Mcp, "/developers": Developers };

export default function ProductPage({ route }: { route: ProductRoute }) {
  const { hash } = useLocation();
  useEffect(() => {
    const meta = productRoutes.find(p => p.route === route)!;
    document.title = meta.title;
    setMetaDescription(meta.description);
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [route, hash]);
  const Content = pages[route];
  return (
    <div className="ac-product ac-interior">
      <SkipLink />
      <Nav />
      <main id="main-content" tabIndex={-1}>
        <Content />
      </main>
      <Footer />
    </div>
  );
}
