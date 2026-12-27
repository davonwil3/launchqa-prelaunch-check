import { normalizeRoute } from "./fingerprint";
import type { AppMapCheckpoint, AppMapPageRecord, AppMapScanStatus } from "./app-map-types";
import type { OriginRateKind, OriginRateLimiter } from "./origin-rate-limit";

export const SCAN_MAX_BUDGET_SECONDS = 30 * 60;
export const DEFAULT_BATCH_PAGE_COUNT_STAGING = 7;
export const DEFAULT_BATCH_PAGE_COUNT_PRODUCTION = 5;
export const MAX_SAMPLES_PER_ROUTE_PATTERN = 3;

export const DEFAULT_DENY_PATH_FRAGMENTS = [
  "logout",
  "log-out",
  "sign-out",
  "signout",
  "delete",
  "unsubscribe",
  "cancel",
  "billing",
] as const;

export type LaneHooks = {
  /** Called after a page capture is persisted; lane jobs are enqueued elsewhere in a future PR. */
  onPageCaptured?: (input: {
    scanId: string;
    routePattern: string;
    sampleUrl: string;
    environmentKind: OriginRateKind;
  }) => Promise<void>;
};

export type ScanEngineDeps = {
  rateLimiter: OriginRateLimiter;
  laneHooks?: LaneHooks;
  now?: () => Date;
};

export type PlannedBatch = {
  pages: string[];
  routePatterns: string[];
  viewportsPerPage: 2;
  estimatedBrowserSeconds: number;
};

export function scanBudgetSeconds(remainingBrowserSeconds: number): number {
  if (remainingBrowserSeconds <= 0) return 0;
  return Math.min(SCAN_MAX_BUDGET_SECONDS, remainingBrowserSeconds);
}

export function refuseStartMessage(remainingBrowserSeconds: number): string {
  if (remainingBrowserSeconds > 0) return "";
  return "This scan cannot start because your plan has no browser minutes left for this billing period.";
}

export function batchPageCap(environmentKind: OriginRateKind): number {
  return environmentKind === "production" ? DEFAULT_BATCH_PAGE_COUNT_PRODUCTION : DEFAULT_BATCH_PAGE_COUNT_STAGING;
}

export function pathDenied(pathname: string, extraDeny: string[] = []): boolean {
  const lower = pathname.toLowerCase();
  const fragments = [...DEFAULT_DENY_PATH_FRAGMENTS, ...extraDeny.map((item) => item.toLowerCase())];
  return fragments.some((fragment) => fragment && lower.includes(fragment));
}

export function sameOriginHref(href: string, origin: string): string | null {
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return null;
  try {
    const resolved = new URL(href, origin);
    if (resolved.origin !== origin) return null;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    if (pathDenied(resolved.pathname)) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export function orderFrontier(
  knownPages: AppMapPageRecord[],
  candidateUrls: string[],
  origin: string,
): string[] {
  const byPattern = new Map<string, { url: string; lastCheckedAt: string | null; visited: boolean }>();
  for (const page of knownPages) {
    byPattern.set(page.routePattern, {
      url: page.sampleUrl,
      lastCheckedAt: page.lastCheckedAt,
      visited: Boolean(page.lastCheckedAt),
    });
  }
  for (const url of candidateUrls) {
    const pattern = normalizeRoute(url);
    if (!byPattern.has(pattern)) {
      byPattern.set(pattern, { url, lastCheckedAt: null, visited: false });
    }
  }
  const never: string[] = [];
  const stale: Array<{ url: string; at: number }> = [];
  for (const entry of byPattern.values()) {
    if (!entry.visited) {
      never.push(entry.url);
      continue;
    }
    stale.push({ url: entry.url, at: entry.lastCheckedAt ? Date.parse(entry.lastCheckedAt) : 0 });
  }
  never.sort();
  stale.sort((a, b) => a.at - b.at);
  return [...never, ...stale.map((item) => item.url)].filter((url) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  });
}

export function collectRouteSamples(
  urls: string[],
  samplesByPattern: Map<string, string[]>,
): { accepted: string[]; skipped: string[] } {
  const accepted: string[] = [];
  const skipped: string[] = [];
  for (const url of urls) {
    const pattern = normalizeRoute(url);
    const current = samplesByPattern.get(pattern) ?? [];
    if (current.includes(url)) {
      accepted.push(url);
      continue;
    }
    if (current.length >= MAX_SAMPLES_PER_ROUTE_PATTERN) {
      skipped.push(url);
      continue;
    }
    samplesByPattern.set(pattern, [...current, url]);
    accepted.push(url);
  }
  return { accepted, skipped };
}

export function planBatch(input: {
  checkpoint: AppMapCheckpoint;
  knownPages: AppMapPageRecord[];
  origin: string;
  environmentKind: OriginRateKind;
  extraDeny?: string[];
  budgetSecondsLeft: number;
}): PlannedBatch | null {
  if (input.budgetSecondsLeft <= 0) return null;
  const cap = batchPageCap(input.environmentKind);
  const frontier = orderFrontier(input.knownPages, input.checkpoint.frontier, input.origin).filter((url) => {
    try {
      const pathname = new URL(url).pathname;
      return !pathDenied(pathname, input.extraDeny ?? []);
    } catch {
      return false;
    }
  });
  const visited = new Set(input.checkpoint.visitedRoutePatterns);
  const samples = new Map<string, string[]>();
  for (const pattern of visited) {
    const page = input.knownPages.find((item) => item.routePattern === pattern);
    if (page) samples.set(pattern, [page.sampleUrl]);
  }
  const { accepted } = collectRouteSamples(frontier, samples);
  const pages = accepted.slice(0, cap);
  if (pages.length === 0) return null;
  const routePatterns = pages.map((url) => normalizeRoute(url));
  const secondsPerPageViewport = input.environmentKind === "production" ? 8 : 6;
  return {
    pages,
    routePatterns,
    viewportsPerPage: 2,
    estimatedBrowserSeconds: pages.length * 2 * secondsPerPageViewport,
  };
}

export function applyBatchResult(input: {
  checkpoint: AppMapCheckpoint;
  batch: PlannedBatch;
  discoveredLinks: string[];
  origin: string;
  nowIso: string;
  expandFrontier?: boolean;
  /** When set, only these routes count as checked this batch (e.g. skip unchanged reuse). */
  visitedRoutePatterns?: string[];
}): AppMapCheckpoint {
  const visited = new Set(input.checkpoint.visitedRoutePatterns);
  const patternsToVisit = input.visitedRoutePatterns ?? input.batch.routePatterns;
  for (const pattern of patternsToVisit) visited.add(pattern);
  const frontierSet = new Set(input.checkpoint.frontier);
  if (input.expandFrontier !== false) {
    for (const link of input.discoveredLinks) {
      const normalized = sameOriginHref(link, input.origin);
      if (normalized) frontierSet.add(normalized);
    }
  }
  for (const url of input.batch.pages) frontierSet.delete(url);
  const lanes = input.checkpoint.lanes;
  return {
    ...input.checkpoint,
    visitedRoutePatterns: [...visited],
    frontier: [...frontierSet],
    pagesChecked: input.checkpoint.pagesChecked + input.batch.pages.length,
    lastBatchAt: input.nowIso,
    lanes,
  };
}

export const WATCH_PASS_PAGE_CAP = 15;
export const WATCH_PASS_BUDGET_SECONDS = 5 * 60;

export function discoveryBootstrapPagesLeft(checkpoint: AppMapCheckpoint): number | null {
  const cap = checkpoint.discoveryBootstrap?.pageCap;
  if (cap == null) return null;
  return Math.max(0, cap - checkpoint.pagesChecked);
}

/** Stage A: re-check known app map routes only (no frontier expansion). */
export function planWatchKnownBatch(input: {
  knownPages: AppMapPageRecord[];
  origin: string;
  visitedRoutePatterns: string[];
  budgetSecondsLeft: number;
  pageCap?: number;
  environmentKind: OriginRateKind;
}): PlannedBatch | null {
  if (input.budgetSecondsLeft <= 0 || input.knownPages.length === 0) return null;
  const cap = Math.min(input.pageCap ?? WATCH_PASS_PAGE_CAP, WATCH_PASS_PAGE_CAP);
  const allUrls = replayFrontierFromPages(input.knownPages, input.origin);
  const unvisited = allUrls.filter((url) => !input.visitedRoutePatterns.includes(normalizeRoute(url)));
  const pages = (unvisited.length > 0 ? unvisited : allUrls).slice(0, cap);
  if (pages.length === 0) return null;
  const routePatterns = pages.map((url) => normalizeRoute(url));
  const secondsPerPageViewport = input.environmentKind === "production" ? 8 : 6;
  return {
    pages,
    routePatterns,
    viewportsPerPage: 2,
    estimatedBrowserSeconds: pages.length * 2 * secondsPerPageViewport,
  };
}

export function replayFrontierFromPages(pages: AppMapPageRecord[], origin: string): string[] {
  const urls = pages.map((page) => page.sampleUrl).filter(Boolean);
  return [...new Set(urls)].filter((url) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  });
}

export function nextScanStatus(input: {
  budgetSeconds: number;
  browserSecondsUsed: number;
  batch: PlannedBatch | null;
  frontierEmpty: boolean;
}): AppMapScanStatus {
  if (!input.batch && input.frontierEmpty && input.browserSecondsUsed > 0) return "completed";
  if (!input.batch) {
    if (input.browserSecondsUsed >= input.budgetSeconds) return "paused_budget";
    return "completed";
  }
  if (input.browserSecondsUsed + input.batch.estimatedBrowserSeconds >= input.budgetSeconds) {
    return "paused_budget";
  }
  return "running";
}

export async function runPlannedBatch(
  deps: ScanEngineDeps,
  input: {
    scanId: string;
    origin: string;
    environmentKind: OriginRateKind;
    batch: PlannedBatch;
    capturePage: (url: string) => Promise<{ links: string[] }>;
  },
): Promise<{ links: string[] }> {
  const discovered: string[] = [];
  for (const url of input.batch.pages) {
    await deps.rateLimiter.waitForOrigin(input.origin);
    const result = await input.capturePage(url);
    discovered.push(...result.links);
    await deps.laneHooks?.onPageCaptured?.({
      scanId: input.scanId,
      routePattern: normalizeRoute(url),
      sampleUrl: url,
      environmentKind: input.environmentKind,
    });
  }
  return { links: discovered };
}