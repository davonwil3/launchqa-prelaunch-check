import {
  buildScanFindingPresentation,
  calibratePublicScanSeverity,
  plainMeasuredForProblem,
  sanitizeVisibleText,
  templateForRule,
  visibleTextFailsPlainEnglishCheck,
} from "./finding-plain-english";
import { scanProblemHasConcreteExample } from "./scan-finding-evidence";
import type { ScanProblem } from "./site-scan";

export type PresentedScanProblem = ScanProblem & {
  plainTitle?: string;
  plainWhere?: string;
  plainMeasured?: string | null;
  plainExplanation?: string;
  plainFix?: string;
  previewScreenshot?: string | null;
};

function visibleDescription(problem: ScanProblem, fallback: string): string {
  const raw = problem.description?.trim() ?? "";
  if (raw.length >= 8 && visibleTextFailsPlainEnglishCheck(raw) == null) return raw;
  return fallback;
}

export function presentScanProblem(
  problem: ScanProblem,
  pageTitle: string,
  pageUrl?: string,
): PresentedScanProblem {
  const templates = templateForRule(problem);
  const presentation = buildScanFindingPresentation(problem, pageTitle, templates, pageUrl);
  const severity = calibratePublicScanSeverity(problem);
  const plainTitle =
    problem.plainTitle?.trim() != null && problem.plainTitle.trim().length > 0
      ? sanitizeVisibleText(problem.plainTitle, presentation.plainTitle)
      : presentation.plainTitle;
  const plainWhere =
    problem.plainWhere?.trim() != null && problem.plainWhere.trim().length > 0
      ? sanitizeVisibleText(problem.plainWhere, presentation.plainWhere)
      : presentation.plainWhere;
  const plainMeasured =
    problem.plainMeasured?.trim() != null && problem.plainMeasured.trim().length > 0
      ? problem.plainMeasured.trim()
      : presentation.plainMeasured;
  const plainExplanation =
    problem.plainExplanation?.trim() != null && problem.plainExplanation.trim().length > 0
      ? sanitizeVisibleText(problem.plainExplanation, presentation.plainExplanation)
      : presentation.plainExplanation;
  const plainFix =
    problem.plainFix?.trim() != null && problem.plainFix.trim().length > 0
      ? sanitizeVisibleText(problem.plainFix, presentation.plainFix)
      : presentation.plainFix;
  const measured =
    problem.plainMeasured ??
    presentation.plainMeasured ??
    plainMeasuredForProblem(problem, pageUrl) ??
    null;
  const plainMeasuredValue =
    measured != null && measured.trim().length > 0
      ? sanitizeVisibleText(measured, presentation.plainTitle)
      : presentation.plainMeasured;
  return {
    ...problem,
    severity,
    plainTitle,
    plainWhere,
    plainMeasured: plainMeasuredValue,
    plainExplanation,
    plainFix,
    description: visibleDescription(problem, plainMeasuredValue ?? plainExplanation),
  };
}

export function finalizePublicScanProblems(
  problems: ScanProblem[],
  pageTitle: string,
  pageUrl?: string,
): PresentedScanProblem[] {
  const kept: PresentedScanProblem[] = [];
  for (const problem of problems) {
    const presented = presentScanProblem(problem, pageTitle, pageUrl);
    if (!scanProblemHasConcreteExample(presented)) continue;
    const titleFail = visibleTextFailsPlainEnglishCheck(presented.plainTitle ?? "");
    const whereFail = visibleTextFailsPlainEnglishCheck(presented.plainWhere ?? "");
    if (titleFail || whereFail) {
      const templates = templateForRule(problem);
      const fallback = buildScanFindingPresentation(problem, pageTitle, templates, pageUrl);
      presented.plainTitle = fallback.plainTitle;
      presented.plainWhere = fallback.plainWhere;
      presented.plainExplanation = fallback.plainExplanation;
      presented.plainFix = fallback.plainFix;
      presented.plainMeasured = fallback.plainMeasured;
      presented.description = visibleDescription(problem, fallback.plainMeasured ?? fallback.plainExplanation);
    }
    if (!scanProblemHasConcreteExample(presented)) continue;
    kept.push(presented);
  }
  return kept;
}

/** Shared name for public scans and autonomous connected-app runs. */
export const finalizeScanFindings = finalizePublicScanProblems;