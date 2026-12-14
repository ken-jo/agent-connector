/** Only display metadata belongs in a manager snapshot. No file bodies or credentials. */
export type Scope = "user" | "project";
export type SurfaceState = "read" | "missing" | "unsupported" | "error" | "unknown";

export interface Host {
  id: string;
  name: string;
  scope: Scope;
  evidence: string;
  surfaces: Record<"servers" | "skills" | "hooks", SurfaceState>;
}

interface Registration {
  host: string;
  scope: Scope;
  name: string;
  /** Display-only label relative to the relevant scope. */
  source: string;
  /** Positive evidence of agent-connector ownership. False includes unknown origin. */
  managed: boolean;
}

export interface Server extends Registration {
  edit?: { id: string; enabled: boolean };
  transport: string;
  /** Same name, different settings within this scope. Not an instruction to merge. */
  conflict: boolean;
}
export type Skill = Registration;
export type Hook = Registration;

export interface Issue {
  host: string;
  scope: Scope;
  severity: "error" | "warn" | "info";
  message: string;
  advice: string;
}

export interface Inventory {
  at: number;
  hosts: Host[];
  servers: Server[];
  skills: Skill[];
  hooks: Hook[];
  issues: Issue[];
}
