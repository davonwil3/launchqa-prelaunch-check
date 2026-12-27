import { isNonVisualScanFinding } from "./finding-screenshot-policy";
import { visibleTextFailsPlainEnglishCheck } from "./finding-plain-english";
import { scanProblemHasConcreteExample } from "./scan-finding-evidence";
import type { PresentedScanProblem } from "./scan-finding-present";
import type { ScanProblem } from "./site-scan";

export type { PresentedScanProblem };

/** Known noisy patterns: shown under “Possible issues”, excluded from headline counts. */
export function scanProblemLikelyFalsePositive(problem: ScanProblem): string | null {
  if (problem.findingSource === "ai") {
    const box = problem.highlightBox;
    if (!box || box.width < 1 || box.height < 1) {
      return "Vision findings need a highlighted region on the screenshot before they count toward totals.";
    }
    return "This vision finding is shown for review until it is confirmed on a second pass.";
  }
  const sel = (problem.element ?? "").toLowerCase();
  const role = (problem.elementRole ?? "").toLowerCase();
  const name = (problem.elementAccessibleName ?? "").toLowerCase();
  const rule = (problem.ruleId ?? "").toLowerCase();

  if (problem.kind === "layout" && (rule === "overlap" || rule === "clipping" || rule.includes("overlap"))) {
    if (role === "navigation" || /\bnav\b/.test(sel) || /\bheader\b/.test(sel) || /\[role=["']navigation["']\]/i.test(sel)) {
      return "Navigation bars and menus often overlap other layers without blocking reading or taps.";
    }
    if (/\bsticky\b/.test(sel) || /\bfixed\b/.test(sel) && /\bheader\b/.test(sel)) {
      return "Sticky headers often cover page content while scrolling; that may be intentional.";
    }
  }

  if (problem.kind === "contrast") {
    if (problem.contrastMeasurable === false) {
      return "Contrast could not be measured reliably on this background (modern CSS colors or gradients).";
    }
    if (
      problem.contrastMeasuredRatio != null &&
      problem.contrastMeasuredRatio <= 1.05 &&
      problem.contrastForeground?.toLowerCase() === "#ffffff" &&
      problem.contrastBackground?.toLowerCase() === "#ffffff"
    ) {
      return "A 1:1 white-on-white reading usually means the scanner could not resolve the real colors, not a confirmed contrast defect.";
    }
    if (/\blogo\b/.test(name) || /\blogo\b/.test(sel) || (role === "img" && /\bheader\b/.test(sel))) {
      return "Logo graphics are often decorative and may not need the same contrast as body text.";
    }
  }

  if (
    problem.kind === "layout" &&
    /cookie|consent banner covers/i.test(problem.description)
  ) {
    return "Dismissible cookie banners often cover content until accepted; this may be expected on first load.";
  }

  return null;
}

export function scanProblemHasClearWhereLine(problem: PresentedScanProblem): boolean {
  const where = problem.plainWhere?.trim() ?? "";
  if (where.length < 10) return false;
  return visibleTextFailsPlainEnglishCheck(where) == null;
}

export function scanProblemCountsTowardTotals(problem: PresentedScanProblem): boolean {
  const fp = scanProblemLikelyFalsePositive(problem);
  if (fp) return false;
  if (!scanProblemHasClearWhereLine(problem)) return false;
  return scanProblemHasConcreteExample(problem);
}

export function partitionPresentedScanProblems<T extends PresentedScanProblem>(problems: T[]): {
  primary: T[];
  possible: Array<{ problem: T; reason: string }>;
} {
  const primary: T[] = [];
  const possible: Array<{ problem: T; reason: string }> = [];
  for (const problem of problems) {
    const reason = scanProblemLikelyFalsePositive(problem);
    if (reason) {
      possible.push({ problem, reason });
      continue;
    }
    if (!scanProblemHasClearWhereLine(problem) || !scanProblemHasConcreteExample(problem)) {
      possible.push({
        problem,
        reason: isNonVisualScanFinding(problem)
          ? "This item needs a clearer description before it should block a launch."
          : "This item is missing a highlighted screenshot or a clear location line.",
      });
      continue;
    }
    primary.push(problem);
  }
  return { primary, possible };
}