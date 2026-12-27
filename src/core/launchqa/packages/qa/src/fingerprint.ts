import { createHash } from "node:crypto";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;

/**
 * Collapse a URL path for stable matching: numeric and UUID path segments become `:id`.
 * Query strings and fragments are stripped. Viewport is not part of the route key.
 */
export function normalizeRoute(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "/";
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  const normalized = segments.map((segment) => {
    const decoded = decodeURIComponent(segment);
    if (NUMERIC_SEGMENT.test(decoded) || UUID_RE.test(decoded)) return ":id";
    return decoded.toLowerCase();
  });
  const path = normalized.length ? `/${normalized.join("/")}` : "/";
  return `${parsed.origin}${path}`;
}

export type ScanFindingFingerprintInput = {
  kind: string;
  routePattern: string;
  ruleId: string;
  element: string | null;
  message: string;
};

/**
 * Stable identity for a public-scan problem across runs.
 * Viewport is intentionally excluded so the same defect on desktop and mobile groups as one issue.
 */
/** Group repeated nav/list items that only differ by nth-of-type index. */
export function normalizeSelectorPattern(selector: string): string {
  return selector.replace(/nth-of-type\(\d+\)/gi, "nth-of-type(*)");
}

export function findingFingerprint(input: ScanFindingFingerprintInput): string {
  const fields = [
    input.kind.trim().toLowerCase(),
    input.routePattern.trim(),
    input.ruleId.trim().toLowerCase(),
    normalizeSelectorPattern((input.element ?? "").trim()).toLowerCase(),
    input.message.trim().toLowerCase(),
  ];
  return createHash("sha256").update(fields.join("|")).digest("hex").slice(0, 24);
}

/** Same defect on different routes groups to one finding in the inbox. */
export function siteWideScanFingerprint(
  input: Omit<ScanFindingFingerprintInput, "routePattern">,
): string {
  return findingFingerprint({ ...input, routePattern: "site" });
}