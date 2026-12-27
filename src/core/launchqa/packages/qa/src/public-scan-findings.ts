import { isLaunchSiteRuleId } from "./launch-basics";
import { findingCategoryForScanProblem } from "./scan-finding-category";
import { whyItMattersForScanProblem } from "./scan-why-it-matters";
import { plainElementLabel, plainScanDescription } from "./finding-element-label";
import { buildScanFindingTicket } from "./finding-ticket";
import { contrastReproSteps, scanContrastMetaFromProblem } from "./scan-fix-prompt";
import { contrastActualDetail, parseViewportString } from "./scan-contrast";
import { PUBLIC_SCAN_REPORT_APPLICATION_ID } from "./scan-report";
import { FINDING_RECORDING_PREFIX } from "./finding-recordings";
import { randomUUID } from "node:crypto";
import { FINDING_RECORDING_MAX_BYTES } from "../../contracts/src/recording";
import type { IdSource } from "./ids";
import type {
  FindingRecord,
  PublicScanFindingSource,
  PublicScanProblemRecord,
  PublicScanRunRecord,
  QaState,
} from "./state";

export const PUBLIC_SITE_SCAN_WORKFLOW_KEY = "public-site-scan";
const REPRODUCED_AGAIN_LABEL = "Reproduced again in a fresh browser pass before filing.";

export function isPublicSiteScanFinding(finding: Pick<FindingRecord, "workflowKey" | "publicScanSource">): boolean {
  return finding.workflowKey === PUBLIC_SITE_SCAN_WORKFLOW_KEY && finding.publicScanSource != null;
}

export function publicScanFindingEligibleForHandoff(finding: FindingRecord): boolean {
  if (finding.status === "dismissed" || finding.status === "resolved") return false;
  if (isPublicSiteScanFinding(finding)) return true;
  return finding.verification === "confirmed";
}

export function siteLabelFromOrigin(origin: string): string {
  try {
    return new URL(origin).hostname.replace(/^www\./i, "");
  } catch {
    return origin;
  }
}

const EXPECTED_BY_SCAN_RULE_ID: Record<string, string> = {
  "human.control.empty_label": "Every control should have a visible label or an accessible name.",
  "human.form.missing_label": "Every form field should have a visible label or an accessible name.",
  "human.form.required_unmarked": "Required fields should be marked so people know what they must fill in.",
  "human.image.oversized": "Images should be sized appropriately for the page so they do not slow loading or break layout.",
  "human.mobile.tap_targets_close": "Tap targets on mobile should be far enough apart to tap one control without hitting another.",
  "human.placeholder.example_link": "Published pages should not keep placeholder example.com links.",
  "human.placeholder.lorem": "Published pages should not show lorem ipsum or other filler placeholder copy.",
  "human.placeholder.todo": "Published pages should not leave TODO or TBD notes in visible copy.",
  "human.placeholder.template_braces": "Published pages should not show unreplaced template placeholders.",
  "human.placeholder.undefined": "Visible copy should not show the word undefined where real content belongs.",
  "human.placeholder.null": "Visible copy should not show the word null where real content belongs.",
  "human.placeholder.nan": "Visible copy should not show NaN where real content belongs.",
  "human.placeholder.object_object": "Visible copy should not show raw object values instead of formatted content.",
  "human.placeholder.test_label": "Published pages should not show test-only labels in customer-facing copy.",
  "human.spelling.likely_typo": "Visible copy should be spelled correctly for a polished launch.",
  "launch.canonical.missing": "Each page should have a canonical URL that points at its preferred live address.",
  "launch.canonical.other_host": "The canonical URL should point to this site's own preferred hostname.",
  "launch.canonical.staging": "The canonical URL should not point at a staging or localhost host in production.",
  "launch.hidden.noindex_meta_robots": "Pages meant to be indexed should not carry a noindex robots meta tag.",
  "launch.hidden.noindex_meta_googlebot": "Pages meant to be indexed should not block Googlebot with a noindex directive.",
  "launch.hidden.noindex_header": "Pages meant to be indexed should not be blocked by an X-Robots-Tag noindex header.",
  "launch.hidden.robots_site": "The site's robots policy should allow crawling of pages meant to be public.",
  "launch.https.no_redirect": "Visitors should be redirected from HTTP to HTTPS for this site.",
  "launch.tls.expiry": "The TLS certificate should be valid and not close to expiring.",
  "launch.title.missing": "Each page should have a non-empty HTML title element.",
  "launch.title.duplicate": "Each page should have a distinct title so search results and tabs are easy to tell apart.",
  "launch.meta.description.missing": "Each page should have a meta description that summarizes the page for search results.",
  "launch.preview.missing_both": "Link previews should include Open Graph title and description tags.",
  "launch.preview.missing_og_title": "Link previews should include an Open Graph title tag.",
  "launch.preview.missing_og_image": "Link previews should include an Open Graph image for social shares.",
  "launch.mixed_content.http_resource": "HTTPS pages should not load active resources over plain HTTP.",
  "launch.image.missing_alt": "Informative images should include alt text that describes their purpose.",
  "launch.mobile.missing_viewport_meta": "Pages should include a viewport meta tag so mobile layouts scale correctly.",
  "launch.mobile.horizontal_overflow": "The page should fit within the mobile viewport without horizontal scrolling.",
  "launch.page.slow_full_load": "The page should finish loading within a reasonable time on a typical connection.",
  "launch.security.headers_advice": "Security-related response headers should follow common hardening guidance for public pages.",
};

export function expectedForScanKind(kind: PublicScanProblemRecord["kind"]): string {
  switch (kind) {
    case "layout":
      return "The page layout should not have overlapping, clipped, or misaligned content at the checked screen size.";
    case "contrast":
      return "Text should have enough contrast against its background to be easy to read.";
    case "console":
      return "The page should load without JavaScript errors in the browser console.";
    case "request":
      return "Resources the page requests should load successfully.";
    case "link":
      return "Links on the page should point to URLs that respond successfully.";
    case "secret":
      return "The page and its assets should not expose secret API keys or credentials.";
    case "launch":
      return "Pages should be ready for launch: visible to search when intended, titled, preview-friendly, served over HTTPS, and using a valid certificate.";
    case "journey":
      return "Primary user paths should work without console errors, failed requests, or blocked unsafe actions on the pages checked.";
    default:
      return "The page should not show this problem.";
  }
}

export function expectedForScanProblem(
  kind: PublicScanProblemRecord["kind"],
  ruleId?: string | null,
): string {
  if (ruleId && EXPECTED_BY_SCAN_RULE_ID[ruleId]) return EXPECTED_BY_SCAN_RULE_ID[ruleId];
  return expectedForScanKind(kind);
}

const KIND_LABEL: Record<PublicScanProblemRecord["kind"], string> = {
  layout: "Layout issue",
  contrast: "Low contrast text",
  console: "Console error",
  request: "Failed request",
  link: "Broken link",
  secret: "Exposed secret",
  launch: "Launch basics",
  journey: "Journey check",
};

function pageLabel(pageTitle: string, pageUrl: string): string {
  const title = pageTitle.trim();
  if (title && title !== pageUrl) return title.slice(0, 120);
  try {
    const path = new URL(pageUrl).pathname;
    return path === "/" ? "home page" : path.slice(0, 120);
  } catch {
    return pageUrl.slice(0, 120);
  }
}

export function titleForScanProblem(
  problem: Pick<PublicScanProblemRecord, "kind" | "ruleId">,
  pageTitle: string,
  pageUrl: string,
  origin?: string,
): string {
  if (problem.kind === "launch" && isLaunchSiteRuleId(problem.ruleId)) {
    const site =
      origin != null ? siteLabelFromOrigin(origin) : siteLabelFromOrigin(pageUrl);
    return `Launch basics (site-wide) on ${site}`;
  }
  return `${KIND_LABEL[problem.kind]} on ${pageLabel(pageTitle, pageUrl)}`;
}

function findExistingScanFinding(
  findings: FindingRecord[],
  origin: string,
  fingerprint: string,
): FindingRecord | undefined {
  return findings.find(
    (item) =>
      item.workflowKey === PUBLIC_SITE_SCAN_WORKFLOW_KEY &&
      item.publicScanSource?.origin === origin &&
      item.fingerprint === fingerprint &&
      item.status !== "dismissed",
  );
}

export type ScanProblemFindingMap = Record<string, string>;

function problemMapKey(scanId: string, problemId: string): string {
  return `${scanId}:${problemId}`;
}

function findingSummaryLine(plainExplanation?: string, occurrenceSummary?: string | null): string {
  const plain = plainExplanation?.trim() ?? "";
  const occurrence = occurrenceSummary?.trim() ?? "";
  if (plain && occurrence && plain === occurrence) return plain;
  return [plain, occurrence].filter(Boolean).join(" ");
}

function applicationIdForScanFinding(scan: PublicScanRunRecord): string {
  const linked = scan.linkedApplicationId?.trim();
  if (linked) return linked;
  return PUBLIC_SCAN_REPORT_APPLICATION_ID;
}

function recordingBytesFromProblem(problem: PublicScanProblemRecord): Buffer | null {
  const value = problem.recording;
  if (!value) return null;
  const prefix = "data:video/webm;base64,";
  const raw = value.startsWith(prefix) ? value.slice(prefix.length) : value.startsWith("lqscanrec:") ? null : value;
  if (!raw) return null;
  try {
    const bytes = Buffer.from(raw.replace(/\s/g, ""), "base64");
    if (bytes.byteLength < 1 || bytes.byteLength > FINDING_RECORDING_MAX_BYTES) return null;
    return bytes;
  } catch {
    return null;
  }
}

function buildFindingFromProblem(
  ids: IdSource,
  scan: PublicScanRunRecord,
  pageUrl: string,
  pageTitle: string,
  problem: PublicScanProblemRecord,
  now: string,
): FindingRecord {
  const site = siteLabelFromOrigin(scan.origin);
  const source: PublicScanFindingSource = {
    scanId: scan.id,
    problemId: problem.id,
    pageUrl,
    origin: scan.origin,
    kind: problem.kind,
    ruleId: problem.ruleId,
    element: problem.element,
    viewport: problem.viewport,
    baselineScreenshot: problem.screenshot,
    recheckScreenshot: null,
    highlightBox: problem.highlightBox ?? null,
    elementAccessibleName: problem.elementAccessibleName ?? null,
    elementRole: problem.elementRole ?? null,
    contrastForeground: problem.contrastForeground ?? null,
    contrastBackground: problem.contrastBackground ?? null,
    contrastMeasuredRatio: problem.contrastMeasuredRatio ?? null,
    contrastMinimumRatio: problem.contrastMinimumRatio ?? null,
  };
  const contrastMeta = scanContrastMetaFromProblem(pageUrl, problem);
  const plainSummary = plainScanDescription({
    kind: problem.kind,
    description: problem.description,
    selector: problem.element,
    accessibleName: problem.elementAccessibleName,
    role: problem.elementRole,
  });
  const ticket = buildScanFindingTicket({
    kind: problem.kind,
    pageUrl,
    pageTitle,
    description: problem.description,
    viewport: problem.viewport,
    element: problem.element,
    severity: problem.severity,
    ruleId: problem.ruleId ?? null,
    elementAccessibleName: problem.elementAccessibleName,
    elementRole: problem.elementRole,
  });
  const title =
    problem.plainTitle ??
    (problem.kind === "launch"
      ? titleForScanProblem(problem, pageTitle, pageUrl, scan.origin)
      : ticket.title);
  const clipBytes = recordingBytesFromProblem(problem);
  const clipId = clipBytes ? randomUUID() : null;
  const unrechecked = problem.rechecked === false;

  return {
    id: ids.next("finding"),
    applicationId: applicationIdForScanFinding(scan),
    applicationName: site,
    environmentId: "public",
    fingerprint: problem.fingerprint,
    title,
    summary: findingSummaryLine(problem.plainExplanation ?? plainSummary, problem.occurrenceSummary),
    whyItMatters: problem.plainExplanation ?? whyItMattersForScanProblem(problem),
    nextStep: problem.plainFix ?? "Use the fix prompt or Fix in Cursor / Claude Code, then check this page again.",
    severity: problem.severity,
    severitySource: "approved_rule",
    status: "confirmed",
    verification: unrechecked ? "needs_review" : "confirmed",
    reproducedCount: unrechecked ? 1 : 2,
    reproductionRate: null,
    reportedTo: null,
    expected: contrastMeta
      ? `Text and background contrast on ${plainElementLabel({
          selector: contrastMeta.selector,
          accessibleName: contrastMeta.accessibleName,
          role: contrastMeta.role,
        })} meets at least ${contrastMeta.minimumRatio}:1 at ${contrastMeta.viewportPhrase}.`
      : ticket.expected,
    actual:
      problem.plainMeasured ??
      (contrastMeta
        ? contrastActualDetail({
            selector: contrastMeta.selector,
            accessibleName: contrastMeta.accessibleName,
            role: contrastMeta.role,
            foreground: contrastMeta.foreground,
            background: contrastMeta.background,
            measuredRatio: contrastMeta.measuredRatio,
            minimumRatio: contrastMeta.minimumRatio,
          })
        : ticket.actual),
    impact: ticket.impact,
    reproSteps: contrastMeta ? contrastReproSteps(contrastMeta) : ticket.reproSteps,
    hypothesis: null,
    deployment: null,
    commit: null,
    oracleId: null,
    workflowKey: PUBLIC_SITE_SCAN_WORKFLOW_KEY,
    assertionSignature: `${problem.kind}:${problem.ruleId}`,
    evidence: [],
    fixture: false,
    createdAt: now,
    updatedAt: now,
    history: [
      { at: now, label: "Found by a site scan.", actor: "launchqa" },
      ...(unrechecked ? [] : [{ at: now, label: REPRODUCED_AGAIN_LABEL, actor: "verifier" }]),
    ],
    findingCategory: findingCategoryForScanProblem(problem),
    classification: "confirmed_defect",
    reproductionStatus: unrechecked ? "single_observation" : "reproduced",
    redactionStatus: problem.kind === "secret" ? "redacted" : "none",
    publicScanSource: source,
    recordingRef: clipId ? `${FINDING_RECORDING_PREFIX}${clipId}` : null,
    reproduction: contrastMeta
      ? {
          url: pageUrl,
          viewport: parseViewportString(problem.viewport),
          role: contrastMeta.role,
          dsl: null,
          assertions: [],
          scanVerification: contrastMeta.verification,
        }
      : {
          url: pageUrl,
          viewport: parseViewportString(problem.viewport),
          role: problem.elementRole ?? null,
          dsl: null,
          assertions: [],
        },
  };
}

function touchExistingFinding(
  finding: FindingRecord,
  scan: PublicScanRunRecord,
  pageUrl: string,
  problem: PublicScanProblemRecord,
  now: string,
  reopen: boolean,
): FindingRecord {
  const sameScanProblem =
    finding.publicScanSource?.scanId === scan.id &&
    finding.publicScanSource?.problemId === problem.id;
  const historyLabel =
    finding.status === "resolved"
      ? "The same problem showed up again on a site scan."
      : "Seen again on a site scan.";
  const source = finding.publicScanSource
    ? {
        ...finding.publicScanSource,
        scanId: scan.id,
        problemId: problem.id,
        pageUrl,
        baselineScreenshot: problem.screenshot ?? finding.publicScanSource.baselineScreenshot,
        highlightBox: problem.highlightBox ?? finding.publicScanSource.highlightBox ?? null,
      }
    : null;
  const plainSummary = plainScanDescription({
    kind: problem.kind,
    description: problem.description,
    selector: problem.element,
    accessibleName: problem.elementAccessibleName,
    role: problem.elementRole,
  });
  const ticket = buildScanFindingTicket({
    kind: problem.kind,
    pageUrl,
    pageTitle: finding.applicationName || pageUrl,
    description: problem.description,
    viewport: problem.viewport,
    element: problem.element,
    severity: problem.severity,
    ruleId: problem.ruleId ?? null,
    elementAccessibleName: problem.elementAccessibleName,
    elementRole: problem.elementRole,
  });
  const title =
    problem.kind === "launch"
      ? finding.title
      : ticket.title;
  const clipBytes = recordingBytesFromProblem(problem);
  const clipId =
    clipBytes && (!finding.recordingRef || sameScanProblem)
      ? randomUUID()
      : null;
  const unrechecked = problem.rechecked === false;
  const nowReproduced = !unrechecked && finding.reproductionStatus === "single_observation";
  const history = sameScanProblem
    ? finding.history
    : [...finding.history, { at: now, label: historyLabel, actor: "launchqa" }];
  if (source) delete source.provisional;
  return {
    ...finding,
    status: reopen ? "confirmed" : finding.status,
    verification: unrechecked ? finding.verification : "confirmed",
    summary: plainSummary,
    title,
    expected: ticket.expected,
    actual: ticket.actual,
    impact: ticket.impact,
    reproSteps: ticket.reproSteps,
    updatedAt: now,
    publicScanSource: source,
    history: nowReproduced ? [...history, { at: now, label: REPRODUCED_AGAIN_LABEL, actor: "verifier" }] : history,
  reproducedCount: unrechecked ? finding.reproducedCount : Math.max(finding.reproducedCount, 2),
  reproductionStatus: unrechecked ? finding.reproductionStatus : "reproduced",
  recordingRef: clipId
    ? `${FINDING_RECORDING_PREFIX}${clipId}`
    : finding.recordingRef,
  };
}

/**
 * Create or update findings for every problem on a completed scan.
 * Returns a map from `${scanId}:${problemId}` to finding id.
 */
export function applyPublicScanFindings(
  state: QaState,
  scan: PublicScanRunRecord,
  ids: IdSource,
  now: string,
): { state: QaState; problemFindingIds: ScanProblemFindingMap } {
  if (scan.status !== "completed") {
    return { state, problemFindingIds: {} };
  }
  const problemFindingIds: ScanProblemFindingMap = {};
  let findings = [...state.findings];
  let findingRecordingUploads = [...(state.findingRecordingUploads ?? [])];
  const siteProblems = scan.launchBasics?.siteProblems ?? [];
  for (const problem of siteProblems) {
    const pageUrl = scan.origin;
    const key = problemMapKey(scan.id, problem.id);
    const existing = findExistingScanFinding(findings, scan.origin, problem.fingerprint);
    if (existing) {
      const reopen = existing.status === "resolved";
      const updated = touchExistingFinding(existing, scan, pageUrl, problem, now, reopen);
      const bytes = recordingBytesFromProblem(problem);
      if (bytes && updated.recordingRef?.startsWith(FINDING_RECORDING_PREFIX)) {
        const recordingId = updated.recordingRef.slice(FINDING_RECORDING_PREFIX.length);
        findingRecordingUploads = [
          ...findingRecordingUploads.filter((row) => row.findingId !== updated.id),
          {
            id: recordingId,
            findingId: updated.id,
            bytes,
            executionId: scan.id,
            confirmingRunExecutionId: scan.id,
          },
        ];
      }
      findings = findings.map((item) => (item.id === existing.id ? updated : item));
      problemFindingIds[key] = updated.id;
    } else {
      const created = buildFindingFromProblem(ids, scan, pageUrl, scan.origin, problem, now);
      const bytes = recordingBytesFromProblem(problem);
      if (bytes && created.recordingRef?.startsWith(FINDING_RECORDING_PREFIX)) {
        const recordingId = created.recordingRef.slice(FINDING_RECORDING_PREFIX.length);
        findingRecordingUploads = [
          ...findingRecordingUploads.filter((row) => row.findingId !== created.id),
          {
            id: recordingId,
            findingId: created.id,
            bytes,
            executionId: scan.id,
            confirmingRunExecutionId: scan.id,
          },
        ];
      }
      findings.push(created);
      problemFindingIds[key] = created.id;
    }
  }
  for (const page of scan.pages) {
    for (const problem of page.problems) {
      const key = problemMapKey(scan.id, problem.id);
      const existing = findExistingScanFinding(findings, scan.origin, problem.fingerprint);
      if (existing) {
        const reopen = existing.status === "resolved";
        const updated = touchExistingFinding(existing, scan, page.url, problem, now, reopen);
        const bytes = recordingBytesFromProblem(problem);
        if (bytes && updated.recordingRef?.startsWith(FINDING_RECORDING_PREFIX)) {
          const recordingId = updated.recordingRef.slice(FINDING_RECORDING_PREFIX.length);
          findingRecordingUploads = [
            ...findingRecordingUploads.filter((row) => row.findingId !== updated.id),
            {
              id: recordingId,
              findingId: updated.id,
              bytes,
              executionId: scan.id,
              confirmingRunExecutionId: scan.id,
            },
          ];
        }
        findings = findings.map((item) => (item.id === existing.id ? updated : item));
        problemFindingIds[key] = updated.id;
      } else {
        const created = buildFindingFromProblem(ids, scan, page.url, page.title, problem, now);
        const bytes = recordingBytesFromProblem(problem);
        if (bytes && created.recordingRef?.startsWith(FINDING_RECORDING_PREFIX)) {
          const recordingId = created.recordingRef.slice(FINDING_RECORDING_PREFIX.length);
          findingRecordingUploads = [
            ...findingRecordingUploads.filter((row) => row.findingId !== created.id),
            {
              id: recordingId,
              findingId: created.id,
              bytes,
              executionId: scan.id,
              confirmingRunExecutionId: scan.id,
            },
          ];
        }
        findings.push(created);
        problemFindingIds[key] = created.id;
      }
    }
  }
  // Anything still provisional for this scan did not reproduce, so it was never a finding.
  findings = findings.filter(
    (item) =>
      !(item.publicScanSource?.provisional && item.publicScanSource.scanId === scan.id && item.status !== "dismissed"),
  );
  return { state: { ...state, findings, findingRecordingUploads }, problemFindingIds };
}

export type LiveScanFindingChanges = {
  added: FindingRecord[];
  updated: FindingRecord[];
  removedIds: string[];
};

/**
 * Findings to change after one page of a running scan was checked or second-checked.
 * `existingFingerprints` are findings already filed for this site; earlier scans' findings are left
 * alone until the scan finishes.
 */
export function liveScanFindingChanges(input: {
  scan: Pick<PublicScanRunRecord, "id" | "origin">;
  pageUrl: string;
  pageTitle: string;
  problems: PublicScanProblemRecord[];
  existingFingerprints: ReadonlySet<string>;
  /** This scan's provisional findings. */
  provisional: FindingRecord[];
  ids: IdSource;
  now: string;
}): LiveScanFindingChanges {
  const scan = input.scan as PublicScanRunRecord;
  const byFingerprint = new Map(input.problems.map((problem) => [problem.fingerprint, problem]));
  const onThisPage = input.provisional.filter((item) => item.publicScanSource?.pageUrl === input.pageUrl);
  const updated: FindingRecord[] = [];
  const removedIds: string[] = [];
  for (const finding of onThisPage) {
    const problem = byFingerprint.get(finding.fingerprint);
    if (!problem) {
      if (finding.status !== "dismissed") removedIds.push(finding.id);
    } else if (problem.rechecked === true && finding.reproductionStatus === "single_observation") {
      updated.push({
        ...finding,
        verification: "confirmed",
        reproducedCount: 2,
        reproductionStatus: "reproduced",
        updatedAt: input.now,
        history: [...finding.history, { at: input.now, label: REPRODUCED_AGAIN_LABEL, actor: "verifier" }],
      });
    }
  }
  const taken = new Set(input.existingFingerprints);
  const added: FindingRecord[] = [];
  for (const problem of input.problems) {
    if (taken.has(problem.fingerprint)) continue;
    taken.add(problem.fingerprint);
    const created = buildFindingFromProblem(input.ids, scan, input.pageUrl, input.pageTitle, problem, input.now);
    created.publicScanSource!.provisional = true;
    added.push(created);
  }
  return { added, updated, removedIds };
}

/** When every scan problem already has a finding, returns ids without mutating state. */
export function collectScanProblemFindingIds(
  state: QaState,
  scan: PublicScanRunRecord,
): ScanProblemFindingMap | null {
  if (scan.status !== "completed") return {};
  const problemFindingIds: ScanProblemFindingMap = {};
  for (const problem of scan.launchBasics?.siteProblems ?? []) {
    const findingId = findingIdForScanProblem(state, scan.id, problem.id);
    if (!findingId) return null;
    problemFindingIds[problemMapKey(scan.id, problem.id)] = findingId;
  }
  for (const page of scan.pages) {
    for (const problem of page.problems) {
      const findingId = findingIdForScanProblem(state, scan.id, problem.id);
      if (!findingId) return null;
      problemFindingIds[problemMapKey(scan.id, problem.id)] = findingId;
    }
  }
  return problemFindingIds;
}

export function findingIdForScanProblem(
  state: QaState,
  scanId: string,
  problemId: string,
): string | null {
  const key = problemMapKey(scanId, problemId);
  const direct = state.findings.find(
    (item) =>
      !item.publicScanSource?.provisional &&
      item.publicScanSource?.scanId === scanId &&
      item.publicScanSource.problemId === problemId,
  );
  if (direct) return direct.id;
  for (const finding of state.findings) {
    if (!isPublicSiteScanFinding(finding) || !finding.publicScanSource || finding.publicScanSource.provisional) continue;
    if (problemMapKey(finding.publicScanSource.scanId, finding.publicScanSource.problemId) === key) {
      return finding.id;
    }
  }
  return null;
}