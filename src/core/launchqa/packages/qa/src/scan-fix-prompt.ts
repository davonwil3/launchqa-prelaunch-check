import type { FindingRecord, PublicScanProblemRecord, QaState } from "./state";

const PUBLIC_SITE_SCAN_WORKFLOW_KEY = "public-site-scan";
import {
  appendVerificationToAcceptance,
  contrastActualDetail,
  contrastTargetLabel,
  contrastVerificationFromBoxes,
  closestPassingForeground,
  elementDescription,
  parseContrastDescription,
  parseViewportString,
  type ScanContrastVerification,
} from "./scan-contrast";

export function normalizePageUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "") || parsed.origin;
  } catch {
    return url.trim();
  }
}

export function latestCompletedScanForOrigin(state: Pick<QaState, "publicScanRuns">, origin: string) {
  return [...state.publicScanRuns]
    .filter((run) => run.status === "completed" && run.origin === origin)
    .sort(
      (a, b) =>
        Date.parse(b.finishedAt ?? b.createdAt) - Date.parse(a.finishedAt ?? a.createdAt),
    )[0];
}

export function fingerprintOnScanPage(
  run: QaState["publicScanRuns"][number],
  pageUrl: string,
  fingerprint: string,
): boolean {
  const key = normalizePageUrlKey(pageUrl);
  const page = run.pages.find((item) => normalizePageUrlKey(item.url) === key);
  return page?.problems.some((problem) => problem.fingerprint === fingerprint) ?? false;
}

/** Shown at the top of the fix prompt when the issue did not appear on the latest page scan. */
export function publicScanStaleNote(
  state: Pick<QaState, "publicScanRuns"> | null | undefined,
  finding: FindingRecord,
): string | null {
  if (!state || finding.workflowKey !== PUBLIC_SITE_SCAN_WORKFLOW_KEY || !finding.publicScanSource) return null;
  const { pageUrl, origin } = finding.publicScanSource;
  const latest = latestCompletedScanForOrigin(state, origin);
  if (!latest) return null;
  if (fingerprintOnScanPage(latest, pageUrl, finding.fingerprint)) return null;
  return (
    "This finding was not seen on the latest scan of this page. It may already be fixed or the page may have changed. " +
    "Re-check the page before spending time on a fix."
  );
}

export type ScanContrastPromptMeta = {
  pageUrl: string;
  viewportPhrase: string;
  viewport: { width: number; height: number; label: string | null };
  selector: string;
  accessibleName: string | null;
  role: string | null;
  foreground: string | null;
  background: string | null;
  measuredRatio: number;
  minimumRatio: number;
  verification: ScanContrastVerification;
};

export function scanContrastMetaFromProblem(
  pageUrl: string,
  problem: PublicScanProblemRecord,
): ScanContrastPromptMeta | null {
  if (problem.kind !== "contrast") return null;
  const parsed = parseContrastDescription(problem.description);
  const viewport = parseViewportString(problem.viewport);
  if (!parsed || !viewport) return null;
  const accessibleName = problem.elementAccessibleName ?? null;
  const role = problem.elementRole ?? null;
  const foreground = problem.contrastForeground ?? null;
  const background = problem.contrastBackground ?? null;
  const measuredRatio = problem.contrastMeasuredRatio ?? parsed.measuredRatio;
  const minimumRatio = problem.contrastMinimumRatio ?? parsed.minimumRatio;
  const verification = contrastVerificationFromBoxes({
    pageUrl,
    selector: parsed.selector,
    viewport,
    foreground,
    background,
    measuredRatio,
    minimumRatio,
    accessibleName,
    role,
  });
  return {
    pageUrl,
    viewportPhrase: problem.viewport ?? `${viewport.label ?? "viewport"} (${viewport.width}×${viewport.height})`,
    viewport,
    selector: parsed.selector,
    accessibleName,
    role,
    foreground,
    background,
    measuredRatio,
    minimumRatio,
    verification,
  };
}

export function scanContrastMetaFromFinding(finding: FindingRecord): ScanContrastPromptMeta | null {
  const stored = finding.reproduction?.scanVerification;
  if (stored?.kind === "contrast") {
    return {
      pageUrl: stored.pageUrl,
      viewportPhrase: `${stored.viewport.label ?? "viewport"} (${stored.viewport.width}×${stored.viewport.height})`,
      viewport: stored.viewport,
      selector: stored.selector,
      accessibleName: stored.accessibleName,
      role: stored.role,
      foreground: stored.foreground,
      background: stored.background,
      measuredRatio: stored.measuredRatio ?? 0,
      minimumRatio: stored.minimumRatio,
      verification: stored,
    };
  }
  if (!finding.publicScanSource) return null;
  const viewport = parseViewportString(finding.publicScanSource.viewport);
  const parsed = parseContrastDescription(finding.summary || finding.actual);
  if (!parsed || !viewport) return null;
  const src = finding.publicScanSource;
  const verification = contrastVerificationFromBoxes({
    pageUrl: src.pageUrl,
    selector: src.element ?? parsed.selector,
    viewport,
    foreground: src.contrastForeground ?? null,
    background: src.contrastBackground ?? null,
    measuredRatio: src.contrastMeasuredRatio ?? parsed.measuredRatio,
    minimumRatio: src.contrastMinimumRatio ?? parsed.minimumRatio,
    accessibleName: src.elementAccessibleName ?? null,
    role: src.elementRole ?? null,
  });
  return {
    pageUrl: src.pageUrl,
    viewportPhrase: src.viewport ?? finding.publicScanSource.viewport ?? "",
    viewport,
    selector: verification.selector,
    accessibleName: verification.accessibleName,
    role: verification.role,
    foreground: verification.foreground,
    background: verification.background,
    measuredRatio: verification.measuredRatio ?? parsed.measuredRatio,
    minimumRatio: verification.minimumRatio,
    verification,
  };
}

export function contrastReproSteps(meta: ScanContrastPromptMeta): string[] {
  const element = elementDescription({
    selector: meta.selector,
    accessibleName: meta.accessibleName,
    role: meta.role,
  });
  return [
    `Open ${meta.pageUrl}.`,
    `Set the window to ${meta.viewportPhrase}.`,
    `Find ${element}.`,
    contrastActualDetail({
      selector: meta.selector,
      accessibleName: meta.accessibleName,
      role: meta.role,
      foreground: meta.foreground,
      background: meta.background,
      measuredRatio: meta.measuredRatio,
      minimumRatio: meta.minimumRatio,
    }),
  ];
}

export function contrastSuggestedRepair(meta: ScanContrastPromptMeta): string {
  const target = contrastTargetLabel(meta.minimumRatio);
  const lines = [
    `Raise text/background contrast on ${meta.selector} to at least ${meta.minimumRatio}:1 (${target}).`,
    "Adjust the text color, the background color, or both in the component styles for this page.",
  ];
  if (meta.background) {
    const suggestion = closestPassingForeground(meta.background, meta.minimumRatio);
    if (suggestion) {
      lines.push(
        `On the measured background ${meta.background}, setting text to ${suggestion} would meet the target.`,
      );
    }
  }
  return lines.join(" ");
}

export function contrastAcceptanceCriteria(meta: ScanContrastPromptMeta): string {
  const human = [
    `Contrast on ${meta.selector} at ${meta.pageUrl} (${meta.viewportPhrase}) is at least ${meta.minimumRatio}:1.`,
    "LaunchQA re-check replays the stored contrast measurement on that element and viewport.",
  ].join(" ");
  return appendVerificationToAcceptance(human, meta.verification);
}

export function contrastDefinitionOfFixed(meta: ScanContrastPromptMeta): string {
  const colors =
    meta.foreground && meta.background
      ? ` with foreground ${meta.foreground} on background ${meta.background}`
      : "";
  return (
    `Fixed when measured contrast on ${meta.selector}${colors} at ${meta.pageUrl} ` +
    `(${meta.viewportPhrase}) is at least ${meta.minimumRatio}:1 (${contrastTargetLabel(meta.minimumRatio)}). ` +
    "Verify fix re-runs the stored contrast check on that URL, selector, and viewport."
  );
}

export function contrastPackageOverridesForFinding(finding: FindingRecord): {
  reproSteps?: string;
  actual?: string;
  expected?: string;
  suggestedRepair?: string;
  acceptanceCriteria?: string;
  verifyDefinition?: string;
} | null {
  const meta = scanContrastMetaFromFinding(finding);
  if (!meta) return null;
  return {
    reproSteps: contrastReproSteps(meta).join("\n"),
    actual: contrastReproSteps(meta).at(-1) ?? finding.actual,
    expected: `Contrast on ${meta.selector} is at least ${meta.minimumRatio}:1.`,
    suggestedRepair: contrastSuggestedRepair(meta),
    acceptanceCriteria: contrastAcceptanceCriteria(meta),
    verifyDefinition: contrastDefinitionOfFixed(meta),
  };
}

export function sourceSearchHint(finding: FindingRecord, repoConnected: boolean): string {
  const src = finding.publicScanSource;
  if (!src) return "No route hint was recorded. Search the codebase for the reproduction steps and element text.";
  const route = (() => {
    try {
      return new URL(src.pageUrl).pathname || "/";
    } catch {
      return src.pageUrl;
    }
  })();
  const name =
    src.elementAccessibleName?.trim() ||
    finding.reproSteps
      .join(" ")
      .match(/accessible name "([^"]+)"/i)?.[1] ||
    null;
  if (repoConnected) {
    return name
      ? `Search the connected repository for the route ${route} and visible text ${JSON.stringify(name)}.`
      : `Search the connected repository for the route ${route} and the selector ${JSON.stringify(src.element ?? "")}.`;
  }
  return name
    ? `Search the codebase for visible text ${JSON.stringify(name)} and the route ${route}.`
    : `Search the codebase for the route ${route} and selector ${JSON.stringify(src.element ?? "")}.`;
}