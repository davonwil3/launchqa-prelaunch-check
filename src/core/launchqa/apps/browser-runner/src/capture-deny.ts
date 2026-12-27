const DEFAULT_DENY_FRAGMENT =
  /(?:^|[/?#])(?:logout|sign[-_]?out|delete|unsubscribe|cancel|billing)(?:$|[/?#])/i;

export function extraDenyPattern(fragment: string): RegExp | null {
  const trimmed = fragment.trim();
  if (!trimmed || trimmed.length > 120) return null;
  try {
    return new RegExp(trimmed, "i");
  } catch {
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(escaped, "i");
  }
}

export function isDeniedNavigationUrl(url: string, userDenyFragments: string[]): boolean {
  let pathAndQuery = url;
  try {
    const parsed = new URL(url);
    pathAndQuery = `${parsed.pathname}${parsed.search}`;
  } catch {
    pathAndQuery = url;
  }
  if (DEFAULT_DENY_FRAGMENT.test(pathAndQuery)) return true;
  for (const fragment of userDenyFragments) {
    const pattern = extraDenyPattern(fragment);
    if (pattern && (pattern.test(url) || pattern.test(pathAndQuery))) return true;
  }
  return false;
}