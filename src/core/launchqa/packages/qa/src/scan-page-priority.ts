import { normalizeDiscoveryUrl } from "./discovery";
import { urlTemplateKey } from "./discovery-url-template";
import { isObviousPublicMarketingPath } from "./logged-in-app-coverage-classify";

/** Collapse marketing slugs so many /blog/posts share one scan slot. */
export function loggedInScanTemplateKey(url: string, startUrl: string): string | null {
  const key = urlTemplateKey(url, startUrl);
  if (!key) return null;
  const [pathOnly, query] = key.split("?");
  for (const prefix of MARKETING_PATH_PREFIXES) {
    if (pathOnly === prefix) return key;
    if (pathOnly.startsWith(`${prefix}/`) && pathOnly.length > prefix.length + 1) {
      const collapsed = `${prefix}/:slug`;
      return query ? `${collapsed}?${query}` : collapsed;
    }
  }
  return key;
}

export type LoggedInScanPageTier = "app" | "marketing" | "other";

const MARKETING_PATH_PREFIXES = ["/blog", "/tools", "/docs"] as const;

const TIER_RANK: Record<LoggedInScanPageTier, number> = {
  app: 0,
  marketing: 2,
  other: 1,
};

function normalizedPath(pathname: string): string {
  const path = (pathname || "/").toLowerCase();
  return path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path || "/";
}

export function loggedInScanPageTier(pathname: string): LoggedInScanPageTier {
  const path = normalizedPath(pathname);
  if (path === "/" || MARKETING_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return "marketing";
  }
  if (isObviousPublicMarketingPath(pathname)) {
    return "marketing";
  }
  return "other";
}

export function explorationScoreForLoggedInUrl(url: string, startUrl: string): number {
  let bonus = 0;
  try {
    const tier = loggedInScanPageTier(new URL(url, startUrl).pathname);
    if (tier === "marketing") bonus -= 35;
    else bonus += 120;
  } catch {
    return 0;
  }
  return bonus;
}

export type RankedScanCandidate = {
  url: string;
  tier: LoggedInScanPageTier;
  template: string;
};

/** One URL per path template, preferring app-tier URLs when duplicates share a template. */
export function rankLoggedInScanCandidates(input: {
  startUrl: string;
  urls: string[];
}): RankedScanCandidate[] {
  const bestByTemplate = new Map<string, RankedScanCandidate>();
  for (const raw of input.urls) {
    const normalized = normalizeDiscoveryUrl(raw, input.startUrl);
    if (!normalized) continue;
    let pathname = "/";
    try {
      pathname = new URL(normalized).pathname;
    } catch {
      continue;
    }
    const template = loggedInScanTemplateKey(normalized, input.startUrl) ?? normalized;
    const tier = loggedInScanPageTier(pathname);
    const row: RankedScanCandidate = { url: normalized, tier, template };
    const existing = bestByTemplate.get(template);
    if (!existing || TIER_RANK[tier] < TIER_RANK[existing.tier]) {
      bestByTemplate.set(template, row);
    }
  }
  return [...bestByTemplate.values()].sort((a, b) => {
    const byTier = TIER_RANK[a.tier] - TIER_RANK[b.tier];
    if (byTier !== 0) return byTier;
    return a.url.localeCompare(b.url);
  });
}