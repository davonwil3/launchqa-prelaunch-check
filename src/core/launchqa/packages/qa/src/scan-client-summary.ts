import {
  partitionPresentedScanProblems,
  scanProblemCountsTowardTotals,
  type PresentedScanProblem,
} from "./scan-finding-confidence";
import type { ScanPageResult } from "./site-scan";

const SEVERITY_WEIGHT = { critical: 4, high: 3, medium: 2, low: 1 } as const;

export type RankedScanProblem = {
  problem: PresentedScanProblem;
  pageUrl: string;
  pageTitle: string;
  pagesAffected: number;
  score: number;
};

function rankPresentedProblems(
  items: Array<{ problem: PresentedScanProblem; pageUrl: string; pageTitle: string }>,
): RankedScanProblem[] {
  const byFingerprint = new Map<string, RankedScanProblem & { pages: Set<string> }>();
  for (const item of items) {
    const key = item.problem.fingerprint || item.problem.id;
    const existing = byFingerprint.get(key);
    if (!existing) {
      byFingerprint.set(key, {
        problem: item.problem,
        pageUrl: item.pageUrl,
        pageTitle: item.pageTitle,
        pagesAffected: 1,
        score: SEVERITY_WEIGHT[item.problem.severity] ?? 2,
        pages: new Set([item.pageUrl]),
      });
      continue;
    }
    existing.pages.add(item.pageUrl);
    if (SEVERITY_WEIGHT[item.problem.severity] > SEVERITY_WEIGHT[existing.problem.severity]) {
      existing.problem = item.problem;
      existing.pageUrl = item.pageUrl;
      existing.pageTitle = item.pageTitle;
    }
  }
  return [...byFingerprint.values()]
    .map((entry) => ({
      problem: entry.problem,
      pageUrl: entry.pageUrl,
      pageTitle: entry.pageTitle,
      pagesAffected: entry.pages.size,
      score: (SEVERITY_WEIGHT[entry.problem.severity] ?? 2) * entry.pages.size,
    }))
    .sort((a, b) => b.score - a.score);
}

export function summarizePresentedScanProblems(input: {
  pages: ScanPageResult[];
  siteProblems?: PresentedScanProblem[];
  siteOrigin: string;
}): { fixCount: number; topRanked: RankedScanProblem[]; ranked: RankedScanProblem[] } {
  const rows: Array<{ problem: PresentedScanProblem; pageUrl: string; pageTitle: string }> = [];
  for (const page of input.pages) {
    for (const problem of page.problems as PresentedScanProblem[]) {
      if (!scanProblemCountsTowardTotals(problem)) continue;
      rows.push({ problem, pageUrl: page.url, pageTitle: page.title });
    }
  }
  for (const problem of input.siteProblems ?? []) {
    if (!scanProblemCountsTowardTotals(problem)) continue;
    rows.push({ problem, pageUrl: input.siteOrigin, pageTitle: "Site-wide" });
  }
  const ranked = rankPresentedProblems(rows);
  return { fixCount: ranked.length, topRanked: ranked.slice(0, 5), ranked };
}

export type PresentedScanPageSlice = {
  url: string;
  title: string;
  primary: PresentedScanProblem[];
  possible: Array<{ problem: PresentedScanProblem; reason: string }>;
};

export function partitionPresentedScanPages(pages: ScanPageResult[]): PresentedScanPageSlice[] {
  return pages.map((page) => {
    const { primary, possible } = partitionPresentedScanProblems(page.problems as PresentedScanProblem[]);
    return { url: page.url, title: page.title, primary, possible };
  });
}

export function partitionPresentedSiteProblems(problems: PresentedScanProblem[]): {
  primary: PresentedScanProblem[];
  possible: Array<{ problem: PresentedScanProblem; reason: string }>;
} {
  return partitionPresentedScanProblems(problems);
}