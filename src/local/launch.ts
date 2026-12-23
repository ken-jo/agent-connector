import { randomBytes } from "node:crypto";

const secret = () => randomBytes(32).toString("hex");

interface Launch { until: number; monotonicUntil: number; page?: string; token?: string }

/**
 * Opening a browser puts the URL in process arguments, where other programs
 * can read it. The URL therefore carries only a short-lived code. The first
 * page to redeem it receives a session token that never appears in a URL.
 */
export class LaunchCodes {
  private readonly codes = new Map<string, Launch>();
  private readonly sessions = new Map<string, "open" | "revoked">();

  constructor(
    private readonly ttl = 300_000,
    private readonly now = Date.now,
    private readonly monotonic = () => performance.now(),
  ) {}

  /** The monotonic clock can pause during sleep. The wall clock can be changed. */
  private expired(launch: Launch) {
    return this.now() >= launch.until || this.monotonic() >= launch.monotonicUntil;
  }

  issue() {
    const code = secret();
    this.codes.set(code, { until: this.now() + this.ttl, monotonicUntil: this.monotonic() + this.ttl });
    return code;
  }

  /**
   * `page` is a secret chosen by the page, so a reload can repeat its own
   * request. Any other second use means two readers saw the link, however late
   * it arrives. Neither may keep a session.
   */
  redeem(code: unknown, page: unknown): { token: string } | { error: "invalid-launch" | "launch-reused" } {
    const launch = typeof code === "string" ? this.codes.get(code) : undefined;
    if (!launch || typeof page !== "string" || !/^[0-9a-f]{64}$/.test(page)) return { error: "invalid-launch" };
    if (launch.token) {
      if (launch.page === page && this.sessions.get(launch.token) === "open") return { token: launch.token };
      this.sessions.set(launch.token, "revoked");
      return { error: "launch-reused" };
    }
    if (this.expired(launch)) {
      this.codes.delete(code as string);
      return { error: "invalid-launch" };
    }
    launch.page = page;
    launch.token = secret();
    this.sessions.set(launch.token, "open");
    return { token: launch.token };
  }

  /** Why a request may not proceed, or undefined for an open session. */
  refusal(token: unknown) {
    const state = typeof token === "string" ? this.sessions.get(token) : undefined;
    return state === "open" ? undefined : state === "revoked" ? "launch-reused" : "invalid-session";
  }
}
