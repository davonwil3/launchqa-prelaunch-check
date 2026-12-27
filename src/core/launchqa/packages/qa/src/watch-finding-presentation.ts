import type { ScanProblem } from "./site-scan";
import type { FindingRecord } from "./state";
import {
  LOGGED_IN_APP_MAP_WORKFLOW_KEY,
  WATCH_BACKGROUND_WORKFLOW_KEY,
} from "./watch-findings";

export function isWatchAppMapFinding(
  finding: Pick<FindingRecord, "workflowKey" | "watchBackgroundSource">,
): boolean {
  return (
    finding.watchBackgroundSource != null &&
    (finding.workflowKey === LOGGED_IN_APP_MAP_WORKFLOW_KEY ||
      finding.workflowKey === WATCH_BACKGROUND_WORKFLOW_KEY)
  );
}

export function watchKindAsScanKind(kind: string): ScanProblem["kind"] {
  const normalized = kind.trim().toLowerCase();
  if (
    normalized === "contrast" ||
    normalized === "link" ||
    normalized === "layout" ||
    normalized === "console" ||
    normalized === "request" ||
    normalized === "secret" ||
    normalized === "launch" ||
    normalized === "journey"
  ) {
    return normalized;
  }
  if (normalized === "security" || normalized === "access") return "launch";
  return "launch";
}

export function scanProblemFromWatchFinding(finding: FindingRecord): ScanProblem | null {
  const src = finding.watchBackgroundSource;
  if (!src || !isWatchAppMapFinding(finding)) return null;
  return {
    id: src.problemId,
    kind: watchKindAsScanKind(src.kind),
    description: finding.summary || finding.actual,
    severity: finding.severity,
    viewport: src.viewport,
    screenshot: null,
    fingerprint: finding.fingerprint,
    ruleId: src.ruleId,
    element: src.element,
    highlightBox: null,
    elementAccessibleName: null,
    elementRole: null,
    contrastForeground: null,
    contrastBackground: null,
    contrastMeasuredRatio: null,
    contrastMinimumRatio: null,
  };
}

export function watchFindingPageOrigin(pageUrl: string): string {
  try {
    return new URL(pageUrl).origin;
  } catch {
    return pageUrl;
  }
}