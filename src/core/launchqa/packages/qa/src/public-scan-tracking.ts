/**
 * Third-party analytics and ads endpoints often fail or are blocked in automated
 * browsers. They are not actionable launch defects for the free pre-launch check.
 */

const TRACKING_HOST_SUFFIXES = [
  "google-analytics.com",
  "analytics.google.com",
  "googletagmanager.com",
  "googleadservices.com",
  "doubleclick.net",
  "googlesyndication.com",
  "facebook.com",
  "facebook.net",
  "connect.facebook.net",
  "analytics.tiktok.com",
  "bat.bing.com",
  "clarity.ms",
  "hotjar.com",
  "ct.pinterest.com",
  "licdn.com",
  "ads.linkedin.com",
] as const;

const TRACKING_PATH_PATTERNS = [
  /\/ccm\/collect\b/i,
  /\/g\/collect\b/i,
  /\/j\/collect\b/i,
  /\/collect\?/i,
  /googletagmanager\.com\/gtm\.js/i,
  /google-analytics\.com\/[a-z]\//i,
  /\/pagead\//i,
  /\/tr\/?(\?|$)/i,
  /fbevents\.js/i,
] as const;

function hostMatchesTracking(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return TRACKING_HOST_SUFFIXES.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

export function isIgnoredPublicScanTrackingUrl(rawUrl: string): boolean {
  const full = rawUrl.slice(0, 600);
  if (TRACKING_PATH_PATTERNS.some((pattern) => pattern.test(full))) return true;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!hostMatchesTracking(parsed.hostname)) return false;
  if (parsed.hostname.includes("facebook") || parsed.hostname.includes("connect.facebook")) return true;
  if (parsed.hostname.includes("google-analytics") || parsed.hostname.includes("googletagmanager")) return true;
  if (parsed.hostname.includes("doubleclick") || parsed.hostname.includes("googleadservices")) return true;
  if (parsed.hostname.endsWith("google.com")) {
    const path = `${parsed.pathname}${parsed.search}`;
    return path.includes("/ccm/") || path.includes("/collect") || path.includes("/pagead/");
  }
  return false;
}

export function isIgnorablePublicScanFailedRequest(input: {
  url: string;
  status: number | null;
  error: string | null;
  pageUrl?: string;
}): boolean {
  if (input.error === "The page did not load." && input.pageUrl && input.url === input.pageUrl) {
    return false;
  }
  if (isIgnoredPublicScanTrackingUrl(input.url)) return true;
  if (input.error?.startsWith("Skipped: no time was left for this view")) return true;
  return false;
}

export function isIgnorablePublicScanConsoleError(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.trim() === "page_time_used") return true;
  if (lower.includes("err_failed") || lower.includes("failed to load resource")) return true;
  if (lower.includes("err_blocked_by_client")) return true;
  if (lower.includes("inspector")) return true;
  for (const marker of [
    "google-analytics",
    "googletagmanager",
    "gtm.js",
    "doubleclick",
    "googleadservices",
    "fbevents",
    "facebook.net",
    "/ccm/collect",
    "g/collect",
  ]) {
    if (lower.includes(marker)) return true;
  }
  return false;
}