import { MIN_REQUEST_DELAY_MS } from "./site-scan";

export type OriginRateKind = "staging" | "production";

export type OriginRateLimiterOptions = {
  kind: OriginRateKind;
  /** Minimum milliseconds between two requests to the same origin. */
  minGapMs?: number;
  /** Slowdown multiplier applied after a 429 or 503 (caller reports via noteThrottle). */
  throttleMultiplier?: number;
};

const DEFAULT_RPS: Record<OriginRateKind, number> = {
  staging: 2,
  production: 1,
};

type Slot = {
  nextAllowedAt: number;
  throttleUntil: number;
  multiplier: number;
};

/**
 * Shared per-origin limiter for the walk and future lane fetchers.
 * Enforces max requests per second per origin and never goes below MIN_REQUEST_DELAY_MS.
 */
export class OriginRateLimiter {
  private readonly minGapMs: number;
  private readonly maxRps: number;
  private readonly throttleMultiplier: number;
  private readonly slots = new Map<string, Slot>();

  constructor(options: OriginRateLimiterOptions) {
    this.maxRps = DEFAULT_RPS[options.kind];
    this.minGapMs = Math.max(options.minGapMs ?? MIN_REQUEST_DELAY_MS, MIN_REQUEST_DELAY_MS);
    this.throttleMultiplier = options.throttleMultiplier ?? 2;
  }

  gapMsForOrigin(_origin: string): number {
    return Math.max(this.minGapMs, Math.ceil(1000 / this.maxRps));
  }

  async waitForOrigin(origin: string, nowMs = Date.now()): Promise<void> {
    const gap = this.gapMsForOrigin(origin);
    const slot = this.slots.get(origin) ?? { nextAllowedAt: 0, throttleUntil: 0, multiplier: 1 };
    const effectiveGap = gap * slot.multiplier;
    const startAt = Math.max(nowMs, slot.nextAllowedAt, slot.throttleUntil);
    const waitMs = Math.max(0, startAt - nowMs);
    const next = startAt + effectiveGap;
    this.slots.set(origin, { ...slot, nextAllowedAt: next });
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  noteThrottle(origin: string, status: number, nowMs = Date.now()): void {
    if (status !== 429 && status !== 503) return;
    const slot = this.slots.get(origin) ?? { nextAllowedAt: 0, throttleUntil: 0, multiplier: 1 };
    const backoffMs = this.minGapMs * this.throttleMultiplier * 4;
    this.slots.set(origin, {
      nextAllowedAt: slot.nextAllowedAt,
      throttleUntil: nowMs + backoffMs,
      multiplier: Math.min(slot.multiplier * this.throttleMultiplier, 8),
    });
  }
}

/** GET and HEAD are the only methods allowed for read-only site walks and lane fetchers. */
export function isReadOnlyHttpMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "HEAD";
}

export function originFromUrl(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}