import type { ScanProblem } from "./site-scan";

export function enrichScanProblemConfidence(problem: ScanProblem): ScanProblem {
  if (problem.confidenceLevel) return problem;
  if (problem.findingSource === "ai") {
    return {
      ...problem,
      confidenceLevel: "medium",
      confidenceReason: "Vision model finding; confirm on a second pass before treating as definite.",
    };
  }
  if (problem.kind === "contrast" && problem.contrastMeasurable === false) {
    return {
      ...problem,
      confidenceLevel: "low",
      confidenceReason: "Contrast colors could not be measured reliably on this background.",
    };
  }
  if (
    problem.kind === "contrast" &&
    problem.contrastMeasuredRatio != null &&
    problem.contrastMeasuredRatio <= 1.05 &&
    problem.contrastForeground?.toLowerCase() === "#ffffff" &&
    problem.contrastBackground?.toLowerCase() === "#ffffff"
  ) {
    return {
      ...problem,
      confidenceLevel: "low",
      confidenceReason: "Measured 1:1 on white often means the scanner could not resolve modern CSS colors.",
    };
  }
  return {
    ...problem,
    confidenceLevel: "high",
    confidenceReason: null,
  };
}

export function applyConfidenceToProblems(problems: ScanProblem[]): ScanProblem[] {
  return problems.map((problem) => enrichScanProblemConfidence(problem));
}