import { randomBytes } from "node:crypto";

const secret = () => randomBytes(32).toString("hex");

/**
 * Opening a browser puts the URL in process arguments, where other programs
 * can read it. The URL therefore carries only a short-lived code. The first
 * page to redeem it receives a session token that never appears in a URL.
 */
export class LaunchCodes {
  private readonly codes = new Map<string, { until: number; token?: string }>();
  private readonly sessions = new Set<string>();

  constructor(private readonly ttl = 300_000, private readonly now = () => performance.now()) {}

  private expire() {
    for (const [code, { until }] of this.codes) if (this.now() >= until) this.codes.delete(code);
  }

  issue() {
    this.expire();
    const code = secret();
    this.codes.set(code, { until: this.now() + this.ttl });
    return code;
  }

  /** A second use means two readers saw the link. Neither may keep a session. */
  redeem(code: unknown): { token: string } | { error: "invalid-launch" | "launch-reused" } {
    this.expire();
    const entry = typeof code === "string" ? this.codes.get(code) : undefined;
    if (!entry) return { error: "invalid-launch" };
    if (entry.token) {
      this.sessions.delete(entry.token);
      return { error: "launch-reused" };
    }
    entry.token = secret();
    this.sessions.add(entry.token);
    return { token: entry.token };
  }

  valid(token: unknown) {
    return typeof token === "string" && this.sessions.has(token);
  }
}
