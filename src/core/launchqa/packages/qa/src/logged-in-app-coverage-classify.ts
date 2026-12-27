import { normalizeDiscoveryUrl } from "./discovery";

const OBVIOUS_PUBLIC_PREFIXES = [
  "/",
  "/blog",
  "/docs",
  "/tools",
  "/privacy",
  "/terms",
  "/status",
  "/pricing",
  "/about",
  "/contact",
] as const;

function normalizedPath(pathname: string): string {
  const path = (pathname || "/").toLowerCase();
  return path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path || "/";
}

export function isObviousPublicMarketingPath(pathname: string): boolean {
  const path = normalizedPath(pathname);
  return OBVIOUS_PUBLIC_PREFIXES.some(
    (prefix) => path === prefix || (prefix !== "/" && path.startsWith(`${prefix}/`)),
  );
}

export function isLoggedInAppPageForCoverage(
  url: string,
  input: { origin: string; publicFootprintUrls: ReadonlySet<string> },
): boolean {
  const normalized = normalizeDiscoveryUrl(url, input.origin);
  if (!normalized) return false;
  let pathname = "/";
  try {
    pathname = new URL(normalized).pathname;
  } catch {
    return false;
  }
  if (isObviousPublicMarketingPath(pathname)) return false;
  if (input.publicFootprintUrls.has(normalized)) return false;
  return true;
}