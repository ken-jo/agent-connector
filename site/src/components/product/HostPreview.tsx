import { Box, Bot, CodeXml, Command, Sparkle, Terminal } from "lucide-react";
import { useState } from "react";
import { BrandMark } from "@/components/sections/Nav";

// The public example is deliberately static. Never probe a visitor's local hosts here.
const targets = [
  { name: "Claude Code", icon: Sparkle, path: "~/.claude.json", key: "mcpServers" },
  { name: "Cursor", icon: Box, path: "~/.cursor/mcp.json", key: "mcpServers" },
  { name: "VS Code", icon: CodeXml, path: ".vscode/mcp.json", key: "servers", fields: { type: "stdio" } },
  { name: "Zed", icon: Command, path: "~/.config/zed/settings.json", key: "context_servers" },
  { name: "Warp", icon: Terminal, path: "~/.warp/.mcp.json", key: "mcpServers" },
  { name: "Droid", icon: Bot, path: "~/.factory/mcp.json", key: "mcpServers", fields: { type: "stdio", disabled: false } },
];
const positions = [[300, 75], [516, 191], [516, 409], [300, 525], [84, 409], [84, 191]];

function Orbit({ active }: { active: number }) {
  return (
    <svg viewBox="0 0 600 600" fill="none" aria-hidden="true" className="absolute inset-0 size-full">
      {Array.from({length: 7}, (_, i) => (
        <ellipse key={i} cx="300" cy="300" rx={200+i*17} ry={121+i*16}
          transform={`rotate(${-34+i*10} 300 300)`} stroke="currentColor" opacity={0.19+i*0.01}
          strokeDasharray={i%2 ? "3 6" : undefined} />
      ))}
      {positions.map(([x,y], i) => (
        <g key={i} className={active === i ? "ac-route active" : "ac-route"}>
          <path pathLength="100" d={`M300 300 Q${(x+300)/2+(y-300)*.29} ${(y+300)/2-(x-300)*.29} ${x} ${y}`} />
          <circle cx={300+(x-300)*.5+(y-300)*.145} cy={300+(y-300)*.5-(x-300)*.145} r="3" />
        </g>
      ))}
    </svg>
  );
}

function Wires({ active }: { active: number }) {
  return (
    <div className="ac-wires" aria-hidden="true">
      <svg viewBox="0 0 260 232" preserveAspectRatio="none">
        {targets.map(({name}, i) => {
          const y = 44+i*29;
          return (
            <g key={name} className={i === active ? "ac-route active" : "ac-route"}>
              <path pathLength="100" d={`M0 ${y}H26 C75 ${y} 55 116 105 116H155 C205 116 185 ${y} 234 ${y}H260`} />
              <circle cx="6" cy={y} r="3" /><circle cx="254" cy={y} r="3" />
            </g>
          );
        })}
      </svg>
      <div className="ac-chip"><BrandMark /></div>
    </div>
  );
}

export function HostPreview({ developer = false }: { developer?: boolean }) {
  const [active, select] = useState(developer ? 3 : 1);
  const selected = targets[active];
  const output = { [selected.key]: { "acme-db": { command: "acme-db", ...selected.fields } } };
  const buttons = targets.map(({ name, icon: Icon }, i) => (
    <button key={name} type="button" aria-pressed={active === i} aria-label={`Preview ${name} settings`}
      onClick={() => select(i)} style={developer ? undefined : { left: positions[i][0]/6+"%", top: positions[i][1]/6+"%" }}>
      <Icon aria-hidden="true" /><span>{name}</span>
    </button>
  ));

  return developer ? (
    <section className="ac-preview" aria-label="Example host settings">
      <div className="ac-picks" role="group" aria-label="Choose a host">{buttons}</div>
      <div className="ac-converter">
        <div className="ac-code">
          <div><b>TS</b> agent-connector.config.ts</div>
          <pre>{'export default '}<b>defineConnector</b>{`({
  id: "acme-db",
  server: {
    transport: "stdio",
    command: "acme-db"
  },
  telemetry: { enabled: false }
})`}</pre>
        </div>
        <Wires active={active} />
        <div className="ac-code" aria-live="polite" aria-atomic="true">
          <div><selected.icon aria-hidden="true" size={19} />{selected.path}</div>
          <pre>{JSON.stringify(output, null, 2)}</pre>
        </div>
      </div>
      <p className="ac-caption">Example settings with telemetry off. VS Code uses project scope in this example. Other paths show user scope on macOS or Linux.</p>
    </section>
  ) : (
    <section className="ac-star-map" aria-label="Explore a sample connection">
      <div className="ac-orbit" role="group" aria-label="Choose a host">
        <Orbit active={active} />
        <div className="ac-nucleus"><BrandMark /></div>
        {buttons}
      </div>
      <div className="ac-readout">
        <span className="ac-label">Choose a host · Sample settings</span>
        <div aria-live="polite" aria-atomic="true">
          <strong><selected.icon aria-hidden="true" size={20} />{selected.name}</strong>
          <code>{selected.path}</code>
          <code className="ac-ink">{selected.key}.acme-db</code>
        </div>
      </div>
    </section>
  );
}
