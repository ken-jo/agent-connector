import { authenticateDevice, deviceMethod, type DeviceCheck } from "./device-auth.js";

export class VaultError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "VaultError";
  }
}

export const intervals = [1, 5, 15, 30, 60] as const;
export type Interval = typeof intervals[number];
export interface Policy { epoch: string; minutes: Interval }
export const initialPolicy: Policy = { epoch: "initial", minutes: 5 };
export function validInterval(n: unknown): n is Interval {
  return intervals.some(choice => choice === n);
}

// A successful verification lives only in this process. A durable epoch
// revokes all processes without ever storing an unlocked flag on disk.
export class VaultProtection {
  private readonly method;
  private epoch = initialPolicy.epoch;
  private deadline = 0;
  private monotonicDeadline = 0;
  private timer?: NodeJS.Timeout;
  private prompt?: AbortController;
  private lifetime = new AbortController();
  private closed = false;

  constructor(
    platform: NodeJS.Platform,
    private readonly policy: () => Policy,
    private readonly verify: DeviceCheck = authenticateDevice,
  ) {
    this.method = deviceMethod(platform);
  }

  invalidate() {
    clearTimeout(this.timer);
    this.deadline = 0;
    this.prompt?.abort();
    this.lifetime.abort();
    this.lifetime = new AbortController();
  }

  close() {
    this.closed = true;
    this.invalidate();
  }

  private sync(policy: Policy) {
    if (this.epoch !== policy.epoch || (this.deadline && (
      Date.now() >= this.deadline || performance.now() >= this.monotonicDeadline ||
      Date.now() < this.deadline - policy.minutes * 60_000
    ))) {
      this.epoch = policy.epoch;
      this.invalidate();
    }
  }

  status() {
    const policy = this.policy();
    this.sync(policy);
    return {
      method: this.method, locked: this.closed || (!!this.method && !this.deadline),
      minutes: this.method ? policy.minutes : null, expiresAt: this.deadline || null,
    };
  }

  requireOpen(policy = this.policy()): AbortSignal {
    this.sync(policy);
    if (this.closed || (this.method && !this.deadline)) throw new VaultError("vault-locked");
    return this.lifetime.signal;
  }

  // A status-only save may be queued before the user opens a locked inbox.
  scope(): AbortSignal {
    this.status();
    return this.lifetime.signal;
  }

  async unlock(signal?: AbortSignal) {
    const current = this.status();
    if (this.closed || signal?.aborted) throw new VaultError("verification-cancelled");
    if (!current.locked) return current;
    if (this.prompt) throw new VaultError("busy");
    const controller = this.prompt = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const result = await this.verify(controller.signal).catch(() => "unavailable");
      const policy = this.policy();
      this.sync(policy);
      if (controller.signal.aborted || result === "cancelled") throw new VaultError("verification-cancelled");
      if (result !== "verified") throw new VaultError("verification-unavailable");
      const duration = policy.minutes * 60_000;
      this.deadline = Date.now() + duration;
      this.monotonicDeadline = performance.now() + duration;
      this.timer = setTimeout(() => this.invalidate(), duration);
      this.timer.unref();
      return this.status();
    } finally {
      signal?.removeEventListener("abort", stop);
      this.prompt = undefined;
    }
  }
}
