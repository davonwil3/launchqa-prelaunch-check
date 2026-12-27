import type { ScanPageResult } from "./site-scan";
import type { ScanProblem } from "./site-scan";
import { normalizeSelectorPattern, siteWideScanFingerprint } from "./fingerprint";

function viewportKind(viewport: string | null | undefined): "desktop" | "mobile" | "other" {
  const v = (viewport ?? "").toLowerCase();
  if (v.includes("iphone") || v.includes("mobile") || v.includes("chromium emulating")) return "mobile";
  if (v.includes("desktop")) return "desktop";
  return "other";
}

export function occurrenceSummaryForPages(
  pageCount: number,
  viewports: ReadonlySet<"desktop" | "mobile" | "other">,
): string {
  if (pageCount <= 1) return "";
  const parts: string[] = [];
  if (viewports.has("desktop")) parts.push("desktop");
  if (viewports.has("mobile")) parts.push("phone");
  const screens =
    parts.length === 2 ? "desktop and phone" : parts[0] === "phone" ? "phone" : parts[0] === "desktop" ? "desktop" : "";
  const pageWord = pageCount === 1 ? "page" : "pages";
  if (screens) return `Found on ${pageCount} ${pageWord} (${screens}).`;
  return `Found on ${pageCount} ${pageWord}.`;
}

/** Header, footer, and nav chrome repeated on every page should dedupe across routes. */
export function isSharedLayoutFinding(problem: ScanProblem): boolean {
  const sel = (problem.element ?? "").toLowerCase();
  const role = (problem.elementRole ?? "").toLowerCase();
  const where = (problem.plainWhere ?? problem.description ?? "").toLowerCase();
  if (role === "navigation" || role === "banner" || role === "contentinfo") return true;
  if (/\b(header|footer|nav|navigation|site-nav|top-bar)\b/.test(sel)) return true;
  if (/\[(role|aria)=['"]?(navigation|banner|contentinfo)/.test(sel)) return true;
  if (/\b(header|footer|navigation|nav bar|site nav)\b/.test(where)) return true;
  return false;
}

function stableLayoutDedupeMessage(problem: ScanProblem): string {
  return (problem.plainTitle ?? problem.description)
    .replace(/https?:\/\/[^\s)]+/g, "URL")
    .replace(/nth-of-type\(\d+\)/gi, "nth-of-type(*)")
    .trim()
    .slice(0, 200)
    .toLowerCase();
}

export function crossPageGroupKey(problem: ScanProblem): string {
  if (isSharedLayoutFinding(problem)) {
    return siteWideScanFingerprint({
      kind: problem.kind,
      ruleId: problem.ruleId,
      element: problem.element
        ? normalizeSelectorPattern(problem.element)
        : (problem.elementAccessibleName ?? null),
      message: stableLayoutDedupeMessage(problem),
    });
  }
  return problem.fingerprint;
}

/**
 * Keeps one finding per fingerprint across the scan and drops duplicates on other pages.
 */
export function collapseCrossPageScanFindings(pages: ScanPageResult[]): ScanPageResult[] {
  type Group = {
    canonical: { pageIndex: number; problemIndex: number };
    pageUrls: Set<string>;
    viewports: Set<"desktop" | "mobile" | "other">;
  };
  const groups = new Map<string, Group>();

  pages.forEach((page, pageIndex) => {
    page.problems.forEach((problem, problemIndex) => {
      const fp = crossPageGroupKey(problem);
      if (!fp) return;
      const existing = groups.get(fp);
      if (!existing) {
        groups.set(fp, {
          canonical: { pageIndex, problemIndex },
          pageUrls: new Set([page.url]),
          viewports: new Set([viewportKind(problem.viewport)]),
        });
        return;
      }
      existing.pageUrls.add(page.url);
      existing.viewports.add(viewportKind(problem.viewport));
    });
  });

  const drop = new Set<string>();
  for (const [fp, group] of groups) {
    if (group.pageUrls.size <= 1) continue;
    const summary = occurrenceSummaryForPages(group.pageUrls.size, group.viewports);
    const { pageIndex, problemIndex } = group.canonical;
    const canonical = pages[pageIndex]?.problems[problemIndex];
    if (canonical) {
      canonical.occurrenceSummary = summary;
      canonical.occurrencePages = [...group.pageUrls]
        .sort((a, b) => a.localeCompare(b))
        .map((url) => {
          const page = pages.find((item) => item.url === url);
          return { url, title: page?.title?.trim() || url };
        });
    }
    for (let pi = 0; pi < pages.length; pi += 1) {
      for (let pj = 0; pj < (pages[pi]?.problems.length ?? 0); pj += 1) {
        if (pi === pageIndex && pj === problemIndex) continue;
        if (crossPageGroupKey(pages[pi]!.problems[pj]!) === fp) {
          drop.add(`${pi}:${pj}:${fp}`);
        }
      }
    }
  }

  return pages.map((page, pageIndex) => ({
    ...page,
    problems: page.problems.filter((problem, problemIndex) => {
      const fp = crossPageGroupKey(problem);
      return !drop.has(`${pageIndex}:${problemIndex}:${fp}`);
    }),
  }));
}