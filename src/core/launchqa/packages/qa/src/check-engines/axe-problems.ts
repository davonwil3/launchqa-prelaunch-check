import type { CaptureAxeViolation } from "../../../contracts/src/scan";
import type { Severity } from "../state";
import type { ScanProblem } from "../site-scan";
import { siteWideScanFingerprint } from "../fingerprint";

function labelFromViolationHtml(html?: string): string | null {
  if (!html) return null;
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.length >= 2 ? text.slice(0, 120) : null;
}

function selectorForViolation(violation: CaptureAxeViolation): string {
  const target = violation.nodes[0]?.target;
  if (Array.isArray(target)) return target.join(" ");
  if (typeof target === "string") return target;
  return violation.id;
}

export function axeScanProblems(input: {
  pageIndex: number;
  pageUrl: string;
  viewportPhrase: string;
  violations: CaptureAxeViolation[];
  screenshot: string | null;
}): ScanProblem[] {
  const problems: ScanProblem[] = [];
  const seen = new Set<string>();

  for (const violation of input.violations.slice(0, 15)) {
    const selector = selectorForViolation(violation).slice(0, 200);
    const accessibleName = labelFromViolationHtml(violation.nodes[0]?.html);
    const description = violation.help.trim().slice(0, 400);
    const fp = siteWideScanFingerprint({
      kind: violation.id === "color-contrast" ? "contrast" : "layout",
      ruleId: `a11y.${violation.id}`,
      element: selector,
      message: violation.id,
    });
    if (seen.has(fp)) continue;
    seen.add(fp);
    const kind = violation.id === "color-contrast" ? ("contrast" as const) : ("layout" as const);
    const severity: Severity = "medium";
    problems.push({
      id: `p${input.pageIndex}-axe-${problems.length}`,
      kind,
      description,
      severity,
      viewport: input.viewportPhrase,
      screenshot: input.screenshot,
      ruleId: `a11y.${violation.id}`,
      element: selector,
      fingerprint: fp,
      elementAccessibleName: accessibleName,
    });
  }
  return problems;
}