import { hostLooksLikePreviewOrStaging } from "../core/launchqa/packages/qa/src/preview-host.js";
import { isAuthOrAccountPage } from "../core/launchqa/packages/qa/src/launch-auth-pages.js";

function normalizePageKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    const href = parsed.href.replace(/\/$/, "") || parsed.href;
    return href;
  } catch {
    return url;
  }
}

const UTILITY_PATH_PATTERNS: RegExp[] = [
  /^\/404\/?$/i,
  /\/404\/?$/i,
  /not[-_]?found/i,
  /^\/admin(\/|$)/i,
  /^\/wp-admin(\/|$)/i,
  /^\/preview(\/|$)/i,
  /^\/draft(\/|$)/i,
  /^\/sandbox(\/|$)/i,
];

export function discoveredPageKeys(urls: string[]): Set<string> {
  return new Set(urls.map(normalizePageKey));
}

/** Pages the site chose to link or sitemap for scanning; noindex on these is worth failing. */
export function pageExpectedIndexable(pageUrl: string, discoveredKeys: Set<string>, pageTitle = ""): boolean {
  if (isAuthOrAccountPage(pageUrl, pageTitle)) return false;
  const key = normalizePageKey(pageUrl);
  if (!discoveredKeys.has(key)) return false;
  let hostname = "";
  let path = pageUrl;
  try {
    const parsed = new URL(pageUrl);
    hostname = parsed.hostname;
    path = parsed.pathname;
  } catch {
    return false;
  }
  if (hostLooksLikePreviewOrStaging(hostname)) return false;
  if (UTILITY_PATH_PATTERNS.some((pattern) => pattern.test(path))) return false;
  return true;
}