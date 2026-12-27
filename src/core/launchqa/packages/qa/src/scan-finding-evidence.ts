import { isNonVisualScanFinding } from "./finding-screenshot-policy";
import {
  buildScanFindingPresentation,
  formatContrastMeasuredLine,
  templateForRule,
  visibleTextFailsPlainEnglishCheck,
} from "./finding-plain-english";
import type { ScanProblem } from "./site-scan";

function hasHighlightOutline(problem: ScanProblem): boolean {
  const box = problem.highlightBox;
  return Boolean(box && box.width >= 1 && box.height >= 1);
}

function hasScreenshotRef(problem: ScanProblem): boolean {
  const shot = problem.screenshot?.trim() ?? "";
  return shot.startsWith("lqshot:") || shot.startsWith("data:image/");
}

function quotedVisibleText(problem: ScanProblem): boolean {
  const name = problem.elementAccessibleName?.trim() ?? "";
  return name.length >= 2;
}

function isHexColor(value: string | null | undefined): boolean {
  const v = value?.trim().toLowerCase() ?? "";
  return /^#[0-9a-f]{6}$/.test(v);
}

/** Contrast findings must show real text, colors, ratio, and an outlined capture. */
export function contrastFindingHasConcreteExample(problem: ScanProblem): boolean {
  if (problem.kind !== "contrast") return false;
  if (!quotedVisibleText(problem)) return false;
  if (!isHexColor(problem.contrastForeground) || !isHexColor(problem.contrastBackground)) return false;
  if (problem.contrastMeasuredRatio == null || problem.contrastMinimumRatio == null) return false;
  if (!formatContrastMeasuredLine(problem)) return false;
  if (!hasScreenshotRef(problem)) return false;
  if (!hasHighlightOutline(problem)) return false;
  const templates = templateForRule(problem);
  const explanation = buildScanFindingPresentation(problem, "Page", templates).plainExplanation;
  if (!explanation || visibleTextFailsPlainEnglishCheck(explanation)) return false;
  return true;
}

function layoutFindingHasConcreteExample(problem: ScanProblem): boolean {
  if (problem.kind !== "layout") return false;
  if (!quotedVisibleText(problem) && problem.ruleId !== "overflow") return false;
  if (!hasScreenshotRef(problem)) return false;
  if (!hasHighlightOutline(problem)) return false;
  const templates = templateForRule(problem);
  const explanation = buildScanFindingPresentation(problem, "Page", templates).plainExplanation;
  if (visibleTextFailsPlainEnglishCheck(explanation)) return false;
  return true;
}

function nonVisualFindingHasConcreteExample(problem: ScanProblem): boolean {
  const description = problem.description.trim();
  if (description.length < 8) return false;
  if (visibleTextFailsPlainEnglishCheck(description)) return false;
  if (problem.kind === "console") {
    return description.includes("error") || description.length >= 12;
  }
  if (problem.kind === "link") {
    return /\b(404|500|failed|returned)\b/i.test(description);
  }
  return true;
}

function interactionFindingHasConcreteExample(problem: ScanProblem): boolean {
  if (problem.kind !== "journey" || !problem.ruleId.startsWith("interaction.")) return false;
  if (!quotedVisibleText(problem)) return false;
  if (!hasScreenshotRef(problem)) return false;
  if (!hasHighlightOutline(problem)) return false;
  const explanation = problem.plainExplanation ?? problem.description;
  return Boolean(explanation) && !visibleTextFailsPlainEnglishCheck(explanation);
}

export function scanProblemHasConcreteExample(problem: ScanProblem): boolean {
  if (isNonVisualScanFinding(problem)) {
    return nonVisualFindingHasConcreteExample(problem);
  }
  if (problem.kind === "journey" && problem.ruleId.startsWith("interaction.")) {
    return interactionFindingHasConcreteExample(problem);
  }
  if (problem.kind === "contrast") return contrastFindingHasConcreteExample(problem);
  if (problem.kind === "layout") return layoutFindingHasConcreteExample(problem);
  if (!hasScreenshotRef(problem)) return false;
  if (!quotedVisibleText(problem) && !problem.elementRole) return false;
  const templates = templateForRule(problem);
  const explanation = buildScanFindingPresentation(problem, "Page", templates).plainExplanation;
  return Boolean(explanation) && !visibleTextFailsPlainEnglishCheck(explanation);
}