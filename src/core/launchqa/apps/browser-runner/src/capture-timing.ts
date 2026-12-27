import { isLowCpuRunnerHost } from "../../../packages/qa/src/runner-host-capacity";

export type CaptureTimingPhase =
  | "context"
  | "route"
  | "goto"
  | "domcontentloaded"
  | "load"
  | "settle"
  | "measure"
  | "screenshot_desktop"
  | "screenshot_mobile"
  | "screenshot_viewport_fallback"
  | "screenshot_cdp"
  | "content"
  | "script_reads"
  | "close"
  | "proxy_close"
  | "secret_maps"
  | "secret_scan"
  | "browser_close"
  | "scan_request_total"
  | "deadline_expired";

const HIGH_CPU_VIEWPORT_DEADLINE_MS = 12_000;
const LOW_CPU_VIEWPORT_DEADLINE_MS = 60_000;
const HIGH_CPU_PAGE_TOTAL_CAP_MS = 20_000;

/** Total wall time for one page URL across all viewports, which run one after another. */
export const PUBLIC_SCAN_PAGE_TOTAL_CAP_MS = HIGH_CPU_PAGE_TOTAL_CAP_MS;

/** @deprecated Prefer {@link publicScanViewportDeadlineMs}. */
export const PUBLIC_SCAN_PAGE_CAPTURE_DEADLINE_MS = HIGH_CPU_VIEWPORT_DEADLINE_MS;

/** A later viewport is not opened with less page time than this. Desktop runs first and may use its
 * whole deadline: on a starved CPU, splitting the page budget leaves neither view finished.
 */
export const PUBLIC_SCAN_VIEWPORT_MIN_START_MS = 6_000;

/** Longest wait for the load event after DOMContentLoaded. */
export const PUBLIC_SCAN_SETTLE_CAP_MS = 3_000;

/** Below this much page time, the accessibility pass is skipped so measuring still fits. */
export const PUBLIC_SCAN_AXE_MIN_REMAINING_MS = 6_000;

/** Budget kept for screenshot, measure, HTML, and close after navigation. */
export const PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS = 6_000;

const DEFAULT_PUBLIC_SCAN_RUNNER_HTTP_CAP_MS = 54_000;
const LOW_CPU_PUBLIC_SCAN_RUNNER_HTTP_CAP_MS = 120_000;
export const PUBLIC_SCAN_RUNNER_HTTP_OVERHEAD_MS = 15_000;

let recentGotoMsEma = 0;

export function recordPublicScanGotoDurationMs(durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return;
  const rounded = Math.round(durationMs);
  recentGotoMsEma =
    recentGotoMsEma <= 0 ? rounded : Math.round(recentGotoMsEma * 0.55 + rounded * 0.45);
}

function positiveIntFromEnv(name: string): number | null {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Per-viewport capture budget (desktop or phone pass), adapted after slow navigations. */
export function publicScanViewportDeadlineMs(): number {
  const fromEnv = positiveIntFromEnv("PUBLIC_SCAN_PAGE_CAPTURE_DEADLINE_MS");
  if (fromEnv != null) return fromEnv;
  const base = isLowCpuRunnerHost() ? LOW_CPU_VIEWPORT_DEADLINE_MS : HIGH_CPU_VIEWPORT_DEADLINE_MS;
  if (recentGotoMsEma <= 0) return base;
  const adapted = recentGotoMsEma * 2 + PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS + 8_000;
  const max = isLowCpuRunnerHost() ? 90_000 : 35_000;
  return Math.min(max, Math.max(base, adapted));
}

/** Wall clock budget for one page URL (desktop + emulated phone, sequential in single-load). */
export function publicScanPageTotalCapMs(): number {
  const fromEnv = positiveIntFromEnv("PUBLIC_SCAN_PAGE_TOTAL_CAP_MS");
  if (fromEnv != null) return fromEnv;
  const perViewport = publicScanViewportDeadlineMs();
  if (isLowCpuRunnerHost()) {
    return Math.min(120_000, perViewport * 2 + 15_000);
  }
  return Math.min(HIGH_CPU_PAGE_TOTAL_CAP_MS, perViewport + 3_000);
}

/** Hard cap for one runner /v1/scan request (reads env on each call for tests). */
export function publicScanRunnerHttpCapMs(): number {
  const fromEnv = positiveIntFromEnv("PUBLIC_SCAN_RUNNER_HTTP_CAP_MS");
  if (fromEnv != null) return fromEnv;
  return isLowCpuRunnerHost() ? LOW_CPU_PUBLIC_SCAN_RUNNER_HTTP_CAP_MS : DEFAULT_PUBLIC_SCAN_RUNNER_HTTP_CAP_MS;
}

export function publicScanRunnerHttpCapForPages(pageCount: number): number {
  const pages = Math.max(1, pageCount);
  return Math.max(
    publicScanRunnerHttpCapMs(),
    pages * publicScanPageTotalCapMs() + PUBLIC_SCAN_RUNNER_HTTP_OVERHEAD_MS,
  );
}

/** @deprecated Prefer {@link publicScanRunnerHttpCapMs} in request handlers. */
export const PUBLIC_SCAN_RUNNER_HTTP_CAP_MS = DEFAULT_PUBLIC_SCAN_RUNNER_HTTP_CAP_MS;

export const CONTEXT_CLOSE_CAP_MS = 3_000;

const CAPTURE_DEADLINE_ERROR = "capture_deadline";
const CAPTURE_ABORT_ERROR = "capture_abort";

export function pageHostFromUrl(pageUrl: string): string {
  try {
    return new URL(pageUrl).hostname;
  } catch {
    return "unknown-host";
  }
}

export function logCapturePhase(input: {
  pageHost: string;
  pageUrl: string;
  viewport: "desktop" | "mobile";
  phase: CaptureTimingPhase;
  durationMs: number;
  elapsedMs: number;
  deadlineMs?: number;
  detail?: Record<string, string | number | boolean | null>;
}): void {
  console.error(
    JSON.stringify({
      event: "public_scan_runner_capture_phase",
      pageHost: input.pageHost,
      pageUrl: input.pageUrl,
      viewport: input.viewport,
      phase: input.phase,
      durationMs: Math.round(input.durationMs),
      elapsedMs: Math.round(input.elapsedMs),
      deadlineMs: input.deadlineMs ?? null,
      ...input.detail,
    }),
  );
}

export function abortAfterMs(
  outer: AbortSignal,
  ms: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  const onOuterAbort = () => controller.abort();
  if (outer.aborted) controller.abort();
  else outer.addEventListener("abort", onOuterAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      outer.removeEventListener("abort", onOuterAbort);
    },
  };
}

export class CaptureDeadline {
  private readonly startedAt = Date.now();
  private teardown: (() => Promise<void>) | null = null;
  private expiredLogged = false;

  private readonly configuredDeadlineMs: number;

  constructor(
    readonly deadlineAt: number,
    readonly pageHost: string,
    readonly pageUrl: string,
    readonly viewport: "desktop" | "mobile",
    private readonly requestSignal?: AbortSignal,
    configuredDeadlineMs?: number,
  ) {
    this.configuredDeadlineMs =
      configuredDeadlineMs ?? Math.max(0, deadlineAt - this.startedAt);
  }

  requestAborted(): boolean {
    return this.requestSignal?.aborted === true;
  }

  async forceExpire(phase: CaptureTimingPhase): Promise<void> {
    await this.onExpired(phase);
  }

  bindTeardown(teardown: () => Promise<void>): void {
    this.teardown = teardown;
  }

  elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  remainingMs(): number {
    return Math.max(0, this.deadlineAt - Date.now());
  }

  expired(): boolean {
    return Date.now() >= this.deadlineAt;
  }

  private async onExpired(phase: CaptureTimingPhase): Promise<void> {
    if (!this.expiredLogged) {
      this.expiredLogged = true;
      logCapturePhase({
        pageHost: this.pageHost,
        pageUrl: this.pageUrl,
        viewport: this.viewport,
        phase: "deadline_expired",
        durationMs: 0,
        elapsedMs: this.elapsedMs(),
        deadlineMs: this.configuredDeadlineMs,
        detail: { during: phase },
      });
    }
    if (this.teardown) await this.teardown().catch(() => undefined);
  }

  async track<T>(phase: CaptureTimingPhase, run: () => Promise<T>): Promise<T> {
    const phaseStart = Date.now();
    try {
      return await run();
    } finally {
      logCapturePhase({
        pageHost: this.pageHost,
        pageUrl: this.pageUrl,
        viewport: this.viewport,
        phase,
        durationMs: Date.now() - phaseStart,
        elapsedMs: this.elapsedMs(),
        deadlineMs: this.configuredDeadlineMs,
      });
    }
  }

  /** Runs work within the remaining page deadline; tears down on expiry. */
  async runBounded<T>(phase: CaptureTimingPhase, run: () => Promise<T>): Promise<T | null> {
    if (this.expired() || this.requestAborted()) {
      await this.onExpired(phase);
      return null;
    }
    const budget = this.remainingMs();
    if (budget <= 0) {
      await this.onExpired(phase);
      return null;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const phaseStart = Date.now();
    try {
      return await this.track(phase, () =>
        Promise.race([
          run(),
          new Promise<T>((_, reject) => {
            timer = setTimeout(() => reject(new Error(CAPTURE_DEADLINE_ERROR)), budget);
          }),
          new Promise<T>((_, reject) => {
            const signal = this.requestSignal;
            if (!signal) return;
            if (signal.aborted) {
              reject(new Error(CAPTURE_ABORT_ERROR));
              return;
            }
            onAbort = () => reject(new Error(CAPTURE_ABORT_ERROR));
            signal.addEventListener("abort", onAbort, { once: true });
          }),
        ]),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === CAPTURE_DEADLINE_ERROR || error.message === CAPTURE_ABORT_ERROR)
      ) {
        await this.onExpired(phase);
        return null;
      }
      throw error;
    } finally {
      if (phase === "goto") {
        recordPublicScanGotoDurationMs(Date.now() - phaseStart);
      }
      if (timer) clearTimeout(timer);
      if (onAbort && this.requestSignal) {
        this.requestSignal.removeEventListener("abort", onAbort);
      }
    }
  }
}

const SCAN_VIDEO_PATH_RE = /\.(mp4|webm|m4v|mov|m3u8)(\?|#|$)/i;

export function shouldAbortScanResourceType(resourceType: string): boolean {
  return resourceType === "media";
}

/** Drop autoplay / background video fetches so load and screenshots are not held on large bodies. */
export function shouldAbortScanRequest(url: string, resourceType: string): boolean {
  if (process.env.LAUNCHQA_SCAN_ALLOW_VIDEO === "1") return false;
  if (shouldAbortScanResourceType(resourceType)) return true;
  if (resourceType !== "fetch" && resourceType !== "xhr" && resourceType !== "other") return false;
  try {
    return SCAN_VIDEO_PATH_RE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export async function runPostCaptureBounded<T>(
  phase: CaptureTimingPhase,
  capMs: number,
  run: () => Promise<T>,
  detail?: Record<string, string | number | boolean | null>,
): Promise<T | null> {
  const started = Date.now();
  try {
    return await Promise.race([
      run(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(50, capMs))),
    ]);
  } finally {
    console.error(
      JSON.stringify({
        event: "public_scan_runner_capture_phase",
        phase,
        durationMs: Date.now() - started,
        capMs,
        ...detail,
      }),
    );
  }
}

export function pageSkippedSlowMessage(): string {
  const seconds = Math.round(publicScanPageTotalCapMs() / 1000);
  return `Skipped: the page did not finish loading within ${seconds} seconds.`;
}

export function pageSkippedNoTimeMessage(): string {
  const seconds = Math.round(publicScanPageTotalCapMs() / 1000);
  return `Skipped: no time was left for this view within the ${seconds} second page limit.`;
}