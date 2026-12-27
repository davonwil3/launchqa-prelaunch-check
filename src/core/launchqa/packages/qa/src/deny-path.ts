import { DEFAULT_DENY_PATH_FRAGMENTS } from "./app-map-engine";

const DEFAULT_DENY_PATH_RE =
  /(?:^|[/?#])(?:logout|log[-_]?out|sign[-_]?out|signout|delete|unsubscribe|cancel|billing)(?:$|[/?#])/i;

function extraDenyPattern(fragment: string): RegExp | null {
  const trimmed = fragment.trim();
  if (!trimmed || trimmed.length > 120) return null;
  try {
    return new RegExp(trimmed, "i");
  } catch {
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(escaped, "i");
  }
}

/** True when a URL must not be scheduled for public scan capture (path deny list). */
export function isDeniedScanPageUrl(
  url: string,
  denyPathFragments: readonly string[] = DEFAULT_DENY_PATH_FRAGMENTS,
): boolean {
  let pathAndQuery = url;
  try {
    const parsed = new URL(url);
    pathAndQuery = `${parsed.pathname}${parsed.search}`;
  } catch {
    pathAndQuery = url;
  }
  if (DEFAULT_DENY_PATH_RE.test(pathAndQuery)) return true;
  for (const fragment of denyPathFragments) {
    const pattern = extraDenyPattern(fragment);
    if (pattern && (pattern.test(url) || pattern.test(pathAndQuery))) return true;
  }
  return false;
}