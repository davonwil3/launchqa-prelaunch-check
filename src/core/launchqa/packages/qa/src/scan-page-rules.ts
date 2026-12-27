/** Which pages of a site are worth a scan slot, and in what order. */

export type LegalPageKind = "privacy" | "terms" | "cookies" | "legal" | "imprint" | "DMCA" | "accessibility statement";

const LEGAL_PAGES: Array<[LegalPageKind, RegExp]> = [
  ["privacy", /^privacy([-_](policy|notice|statement))?$/],
  ["terms", /^(tos|terms([-_](of[-_](service|use|sale)|(and[-_])?conditions))?)$/],
  ["cookies", /^cookies?[-_](policy|notice|statement)$|^cookies$/],
  ["legal", /^legal([-_]?(notice|notices|information))?$/],
  ["imprint", /^(imprint|impressum)$/],
  ["DMCA", /^(dmca([-_]policy)?|copyright[-_]policy)$/],
  ["accessibility statement", /^accessibility([-_]statement)?$/],
];

/** Folders legal pages live in. Anywhere else, such as /shop/cookies or /settings/privacy, is a real page. */
const LEGAL_PARENTS = new Set(["about", "company", "help", "info", "legal", "page", "pages", "policies", "policy", "site", "support"]);
const COLLECTIONS = new Set([
  "article", "articles", "blog", "blogs", "categories", "category", "changelog", "docs", "news", "post", "posts", "tag", "tags",
]);
const APP_SEGMENTS = new Set([
  "account", "accounts", "admin", "app", "billing", "dashboard", "onboarding", "profile", "projects", "settings", "workspace",
]);
const CONVERSION_PAGE =
  /^(sign[-_]?up|register|join|get[-_]started|log[-_]?in|sign[-_]?in|pricing|plans|contact([-_]us)?|checkout|cart|basket)$/;
const LOCALE = /^[a-z]{2}([-_][a-z]{2})?$/;
const SAMPLES_PER_TEMPLATE = 2;

function segmentsOf(url: URL): string[] {
  const segments = url.pathname.toLowerCase().split("/").filter(Boolean);
  return segments[0] && LOCALE.test(segments[0]) ? segments.slice(1) : segments;
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function legalPageKind(url: string): LegalPageKind | null {
  const parsed = parse(url);
  if (!parsed) return null;
  const segments = segmentsOf(parsed);
  const last = segments.at(-1)?.replace(/\.(html?|php|aspx)$/, "");
  if (!last) return null;
  const kind = LEGAL_PAGES.find(([, pattern]) => pattern.test(last))?.[0];
  if (segments[0] === "legal") return kind ?? "legal";
  return kind && segments.slice(0, -1).every((segment) => LEGAL_PARENTS.has(segment)) ? kind : null;
}

/** The template an item of a content collection is built from. Null for index pages and everything else. */
function contentTemplate(url: URL): string | null {
  const segments = segmentsOf(url);
  if (segments.some((segment) => APP_SEGMENTS.has(segment))) return null;
  const at = segments.findLastIndex((segment) => COLLECTIONS.has(segment));
  if (at < 0) return null;
  const depth = segments.length - 1 - at;
  if (depth === 0 && !url.search) return null;
  return `${url.origin}/${segments.slice(0, at + 1).join("/")}/${depth}`;
}

/**
 * Feed it a site's pages in the order they were found. It turns down legal pages, and all but the
 * first two items of each content template. Pages it turns down are not counted as unchecked.
 */
export function createPageSampler(): (url: string) => boolean {
  const samples = new Map<string, Set<string>>();
  return (url) => {
    if (legalPageKind(url)) return false;
    const parsed = parse(url);
    const template = parsed && contentTemplate(parsed);
    if (!template) return true;
    const kept = samples.get(template) ?? new Set<string>();
    samples.set(template, kept);
    const key = url.replace(/\/$/, "");
    if (kept.has(key)) return true;
    if (kept.size >= SAMPLES_PER_TEMPLATE) return false;
    kept.add(key);
    return true;
  };
}

export const PAGE_PRIORITY = { home: 0, conversion: 1, app: 2, topNav: 3, other: 4, contentSample: 5 } as const;

export function pagePriority(url: string, topNav: ReadonlySet<string> = new Set()): number {
  const parsed = parse(url);
  if (!parsed) return PAGE_PRIORITY.other;
  const segments = segmentsOf(parsed);
  if (segments.length === 0) return PAGE_PRIORITY.home;
  if (contentTemplate(parsed)) return PAGE_PRIORITY.contentSample;
  const inCollection = segments.some((segment) => COLLECTIONS.has(segment));
  if (!inCollection && segments.length <= 2 && CONVERSION_PAGE.test(segments.at(-1)!)) return PAGE_PRIORITY.conversion;
  if (APP_SEGMENTS.has(segments[0]!)) return PAGE_PRIORITY.app;
  return topNav.has(url) ? PAGE_PRIORITY.topNav : PAGE_PRIORITY.other;
}

/** The one line the results show for the legal pages that were left out. */
export function skippedLegalPagesLine(urls: Iterable<string>): string | null {
  const found = new Set([...urls].map(legalPageKind));
  const kinds = LEGAL_PAGES.map(([kind]) => kind).filter((kind) => found.has(kind));
  return kinds.length > 0 ? `Skipped legal pages (${kinds.join(", ")}).` : null;
}
