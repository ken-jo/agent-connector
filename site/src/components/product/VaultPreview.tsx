import { useRef, useState } from "react";
import { Check, KeyRound, LockKeyhole, RotateCcw, ShieldCheck, X } from "lucide-react";

const stages = ["Save", "Share", "Review"] as const;
type Stage = typeof stages[number] | "Approved" | "Denied" | "Private";

// This public walkthrough has no key field, persistence or network access.
export function VaultPreview() {
  const [stage, setStage] = useState<Stage>("Save");
  const [session, setSession] = useState(false);
  const decision = useRef<HTMLDivElement>(null);
  function advance(next: Stage) {
    setStage(next);
    decision.current?.focus({ preventScroll: true });
  }
  const step = stage === "Save" ? 0 : stage === "Share" || stage === "Private" ? 1 : 2;
  const done = stage === "Approved" || stage === "Denied" || stage === "Private";
  return (
    <section className="ac-window ac-demo" aria-label="Agent Vault walkthrough">
      <div className="ac-bar">
        <strong><LockKeyhole size={16} /> Agent Vault</strong>
        <span className="ac-label">Interactive demo</span>
      </div>
      <div className="ac-demo-body">
        <ol aria-label="Demo progress">
          {stages.map((name, i) => (
            <li key={name} aria-current={step === i && !done ? "step" : undefined} className={step >= i ? "ac-ink" : ""}>
              <span>{step > i || done ? <Check size={13} /> : i + 1}</span>{name}
            </li>
          ))}
        </ol>
        <div className="ac-alias">
          <span className="ac-key"><KeyRound size={21} /></span>
          <div><strong>work-search</strong><small>Brave Search</small></div>
          <code aria-label="Masked sample key">••••••••</code>
        </div>
        <div ref={decision} tabIndex={-1} aria-live="polite" aria-atomic="true" className="ac-decision outline-none">
          {stage === "Save" && <>
            <h2>Save a sample key</h2>
            <p>In the local app, the value goes into your operating system’s credential store. Your agent receives a save status.</p>
          </>}
          {stage === "Share" && <>
            <h2>Cursor requested work-search</h2>
            <p>Share a reference once or allow discovery until lock, revocation or session exit. Searches still need approval.</p>
          </>}
          {stage === "Review" && <>
            <h2>Allow one Brave search?</h2>
            <p>Cursor wants to search for <strong>“API design guides”</strong>. In the local app, Brave receives the query and authentication when the agent runs this action.</p>
          </>}
          {stage === "Private" && <>
            <h2><LockKeyhole size={20} /> Alias kept private</h2>
            <p>The key stays on your device. Cursor cannot discover this entry. It can request the alias again later.</p>
          </>}
          {stage === "Approved" && <>
            <h2><ShieldCheck size={20} /> One search approved</h2>
            <p>The agent can run this query once and receive titles and URLs. Another search requires a new approval.</p>
          </>}
          {stage === "Denied" && <>
            <h2><X size={20} /> Search denied</h2>
            <p>The query stays local. {session ? "Revoke session sharing in Credentials or lock Vault." : "The one-time reference is spent."}</p>
          </>}
        </div>
        <div className="ac-actions">
          {stage === "Save" && <button className="ac-button primary" onClick={() => advance("Share")}>Save sample key</button>}
          {stage === "Share" && <button className="ac-button primary" onClick={() => { setSession(false); advance("Review"); }}>Allow once</button>}
          {stage === "Share" && <button className="ac-button" onClick={() => { setSession(true); advance("Review"); }}>Allow for this session</button>}
          {stage === "Share" && <button className="ac-button" onClick={() => advance("Private")}>Keep private</button>}
          {stage === "Review" && <>
            <button className="ac-button primary" onClick={() => advance("Approved")}>Approve once</button>
            <button className="ac-button" onClick={() => advance("Denied")}>Deny</button>
          </>}
          {stage !== "Save" && <button className="ac-reset" onClick={() => advance("Save")}><RotateCcw size={14} /> Restart</button>}
        </div>
      </div>
      <p className="ac-simulation">Sample only. No keys are saved or searches sent.</p>
    </section>
  );
}
