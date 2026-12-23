import { useRef, useState } from "react";
import { Check, KeyRound, LockKeyhole, RotateCcw, ShieldCheck, X } from "lucide-react";

const stages = ["Save", "Allow", "Run"] as const;
type Stage = typeof stages[number] | "Denied";

// This public walkthrough has no key field, persistence or network access.
export function VaultPreview() {
  const [stage, setStage] = useState<Stage>("Save");
  const [session, setSession] = useState(false);
  const decision = useRef<HTMLDivElement>(null);
  function advance(next: Stage) {
    setStage(next);
    decision.current?.focus({ preventScroll: true });
  }
  const step = stage === "Save" ? 0 : stage === "Run" ? 2 : 1;
  const done = stage === "Run" || stage === "Denied";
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
          <div><strong>shop-db</strong><small>Database · Only for psql</small></div>
          <code aria-label="Masked sample password">••••••••</code>
        </div>
        <div ref={decision} tabIndex={-1} aria-live="polite" aria-atomic="true" className="ac-decision outline-none">
          {stage === "Save" && <>
            <h2>Save a sample password</h2>
            <p>In the local app, the value goes into your operating system’s credential store. Your agent receives a save status.</p>
          </>}
          {stage === "Allow" && <>
            <h2>Let this session use shop-db?</h2>
            <p>Cursor wants to run <code>psql -c &quot;select count(*) from orders&quot;</code>. Vault asks once. Later commands with this credential do not ask again.</p>
          </>}
          {stage === "Run" && <>
            <h2><ShieldCheck size={20} /> Open {session ? "for this session" : "until Vault locks"}</h2>
            <p>psql receives the password. Cursor receives the result. {session ? "Only this credential stays open after the automatic lock." : "After the automatic lock, Vault asks again."}</p>
          </>}
          {stage === "Denied" && <>
            <h2><X size={20} /> Request denied</h2>
            <p>The command did not start. Cursor learns only that you refused.</p>
          </>}
        </div>
        <div className="ac-actions">
          {stage === "Save" && <button className="ac-button primary" onClick={() => advance("Allow")}>Save sample password</button>}
          {stage === "Allow" && <>
            <button className="ac-button primary" onClick={() => { setSession(false); advance("Run"); }}>Allow until Vault locks</button>
            <button className="ac-button" onClick={() => { setSession(true); advance("Run"); }}>Allow for this session</button>
            <button className="ac-button" onClick={() => advance("Denied")}>Deny</button>
          </>}
          {stage !== "Save" && <button className="ac-reset" onClick={() => advance("Save")}><RotateCcw size={14} /> Restart</button>}
        </div>
      </div>
      <p className="ac-simulation">Sample only. Nothing is saved or run.</p>
    </section>
  );
}
