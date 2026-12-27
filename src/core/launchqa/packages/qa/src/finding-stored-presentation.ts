import { plainElementLabel } from "./finding-element-label";
import {
  buildScanFindingPresentation,
  sanitizeVisibleText,
  templateForRule,
  visibleTextFailsPlainEnglishCheck,
} from "./finding-plain-english";
import { isLocalDeviceFinding } from "./local-device-findings";
import { isPublicSiteScanFinding } from "./public-scan-findings";
import { scanProblemFromWatchFinding } from "./watch-finding-presentation";
import {
  scanProblemHasClearWhereLine,
  scanProblemLikelyFalsePositive,
} from "./scan-finding-confidence";
import { scanProblemHasConcreteExample } from "./scan-finding-evidence";
import type { FindingRecord } from "./state";
import type { ScanProblem } from "./site-scan";

export type StoredFindingPresentation = {
  title: string;
  where: string;
  measured: string | null;
  explanation: string;
  fix: string;
};

function pagePathFromUrl(pageUrl: string): string {
  try {
    const path = new URL(pageUrl).pathname;
    return path || "/";
  } catch {
    return pageUrl;
  }
}

function pageNameFromContext(pageTitle: string, pageUrl: string): string {
  const title = pageTitle.trim();
  const path = pagePathFromUrl(pageUrl);
  if (title && title.length < 80 && !title.startsWith("http") && title !== pageUrl) {
    if (path === "/" && /home/i.test(title)) return "Homepage";
    return title;
  }
  if (path === "/") return "Homepage";
  return path;
}

function sectionPhrase(selector: string | null, role: string | null): string {
  if (selector && /\bfooter\b/i.test(selector)) return "footer";
  if (selector && /\b(header|banner)\b/i.test(selector)) return "top menu";
  if (selector && /\bnav\b/i.test(selector)) return "navigation";
  if (selector && /\b(form)\b/i.test(selector)) return "form";
  if (selector && /\b(main)\b/i.test(selector)) return "main content";
  if (selector && /\bhero\b/i.test(selector)) return "hero";
  if (role === "link" || role === "button") return role === "link" ? "page" : "page";
  return "page";
}

function visibleLabel(input: {
  accessibleName?: string | null;
  role?: string | null;
  selector?: string | null;
}): string {
  const name = input.accessibleName?.trim();
  if (name) return `the “${name.length > 48 ? `${name.slice(0, 45)}…` : name}”`;
  return plainElementLabel({
    selector: input.selector,
    accessibleName: input.accessibleName,
    role: input.role,
  });
}

function scanProblemFromFinding(finding: FindingRecord): ScanProblem | null {
  if (isPublicSiteScanFinding(finding) && finding.publicScanSource) {
    const src = finding.publicScanSource;
    const humanRule = (src.ruleId ?? "").startsWith("human.");
    return {
      id: src.problemId,
      kind: src.kind,
      description: finding.whyItMatters ?? finding.summary ?? finding.actual,
      severity: finding.severity,
      viewport: src.viewport,
      screenshot: src.baselineScreenshot,
      fingerprint: finding.fingerprint,
      ruleId: src.ruleId,
      element: src.elementAccessibleName ?? src.element,
      highlightBox: src.highlightBox ?? null,
      elementAccessibleName: src.elementAccessibleName ?? src.element ?? null,
      elementRole: src.elementRole ?? null,
      contrastForeground: src.contrastForeground ?? null,
      contrastBackground: src.contrastBackground ?? null,
      contrastMeasuredRatio: src.contrastMeasuredRatio ?? null,
      contrastMinimumRatio: src.contrastMinimumRatio ?? null,
      plainTitle: humanRule ? finding.title : undefined,
      plainExplanation: humanRule ? (finding.whyItMatters ?? undefined) : undefined,
      plainFix: humanRule ? (finding.nextStep ?? undefined) : undefined,
      plainMeasured: humanRule ? (finding.actual ?? undefined) : undefined,
    };
  }
  const watch = scanProblemFromWatchFinding(finding);
  if (watch && finding.watchBackgroundSource) {
    const src = finding.watchBackgroundSource;
    return {
      ...watch,
      id: src.problemId,
    };
  }
  if (isLocalDeviceFinding(finding) && finding.localDeviceSource) {
    const src = finding.localDeviceSource;
    return {
      id: src.problemId,
      kind: src.kind,
      description: finding.summary || finding.actual,
      severity: finding.severity,
      viewport: src.viewport,
      screenshot: src.baselineScreenshot,
      fingerprint: finding.fingerprint,
      ruleId: src.ruleId,
      element: src.element,
      highlightBox: src.highlightBox ?? null,
      elementAccessibleName: null,
      elementRole: null,
      contrastForeground: null,
      contrastBackground: null,
      contrastMeasuredRatio: null,
      contrastMinimumRatio: null,
    };
  }
  return null;
}

export function presentStoredFinding(finding: FindingRecord): StoredFindingPresentation {
  const watchSrc = finding.watchBackgroundSource;
  const src =
    finding.publicScanSource ??
    finding.localDeviceSource ??
    (watchSrc
      ? {
          pageUrl: watchSrc.pageUrl,
          element: watchSrc.element,
          elementAccessibleName: null as string | null,
          elementRole: null as string | null,
        }
      : null);
  const problem = scanProblemFromFinding(finding);
  if (problem && src) {
    const pageUrl = src.pageUrl;
    const pageTitle = finding.applicationName || pageUrl;
    const templates = templateForRule(problem);
    const presentation = buildScanFindingPresentation(problem, pageTitle, templates, pageUrl);
    return {
      title: sanitizeVisibleText(presentation.plainTitle, templates.title),
      where: sanitizeVisibleText(presentation.plainWhere, templates.title),
      measured: presentation.plainMeasured,
      explanation: sanitizeVisibleText(presentation.plainExplanation, templates.explanation),
      fix: sanitizeVisibleText(presentation.plainFix, templates.fix),
    };
  }

  const title =
    finding.title.trim().length > 0 && !visibleTextFailsPlainEnglishCheck(finding.title)
      ? finding.title
      : "Issue on this page";
  const labelFields =
    src && "elementAccessibleName" in src
      ? {
          accessibleName: src.elementAccessibleName,
          role: src.elementRole,
          selector: src.element,
        }
      : src
        ? { accessibleName: null, role: null, selector: src.element }
        : null;
  const where = src?.pageUrl && labelFields
    ? `${pageNameFromContext(finding.applicationName, src.pageUrl)}, ${sectionPhrase(src.element, labelFields.role ?? null)}, ${visibleLabel(labelFields)}`
    : finding.summary?.includes(",")
      ? finding.summary
      : `${finding.applicationName}, page, ${finding.summary || finding.title}`;
  return {
    title,
    where,
    measured: finding.actual?.trim() ? finding.actual : null,
    explanation: finding.whyItMatters?.trim() || finding.impact?.trim() || finding.summary,
    fix: finding.nextStep?.trim() || "Fix the underlying issue and run the check again.",
  };
}

function presentedScanProblemFromFinding(finding: FindingRecord): ScanProblem | null {
  return scanProblemFromFinding(finding);
}

/** Null = show in the main inbox; non-null = collapsed “Possible issues”. */
export function storedFindingLowConfidenceReason(finding: FindingRecord): string | null {
  const problem = presentedScanProblemFromFinding(finding);
  if (!problem) return null;
  const plain = presentStoredFinding(finding);
  const presented = { ...problem, plainWhere: plain.where, plainTitle: plain.title };
  const fp = scanProblemLikelyFalsePositive(problem);
  if (fp) return fp;
  if (!scanProblemHasClearWhereLine(presented) || !scanProblemHasConcreteExample(problem)) {
    return "Needs a highlighted screenshot and a clear location line before it belongs in the main list.";
  }
  return null;
}

export function applyStoredPresentationToFinding(finding: FindingRecord): FindingRecord {
  const copy = presentStoredFinding(finding);
  return {
    ...finding,
    title: copy.title,
    summary: copy.where,
    whyItMatters: copy.explanation,
    nextStep: copy.fix,
    actual: copy.measured ?? finding.actual,
    impact: finding.impact?.trim() ? finding.impact : copy.explanation,
  };
}