import type { IdSource } from "./ids";
import { buildScanFindingTicket } from "./finding-ticket";
import { titleForScanProblem } from "./public-scan-findings";
import { findingCategoryForScanProblem } from "./scan-finding-category";
import { whyItMattersForScanProblem } from "./scan-why-it-matters";
import type {
  FindingRecord,
  LocalDeviceFindingSource,
  PublicScanProblemRecord,
  QaState,
} from "./state";

export const LOCAL_DEVICE_SCAN_WORKFLOW_KEY = "local-device-scan";

export type LocalDeviceScanPage = {
  url: string;
  title: string;
  problems: PublicScanProblemRecord[];
};

export type LocalDeviceScanRun = {
  id: string;
  deviceId: string;
  applicationId: string;
  applicationName: string;
  origin: string;
  pages: LocalDeviceScanPage[];
};

export function isLocalDeviceFinding(
  finding: Pick<FindingRecord, "workflowKey" | "localDeviceSource">,
): boolean {
  return finding.workflowKey === LOCAL_DEVICE_SCAN_WORKFLOW_KEY && finding.localDeviceSource != null;
}

function findExistingLocalFinding(
  findings: FindingRecord[],
  applicationId: string,
  origin: string,
  fingerprint: string,
): FindingRecord | undefined {
  return findings.find(
    (item) =>
      item.applicationId === applicationId &&
      item.workflowKey === LOCAL_DEVICE_SCAN_WORKFLOW_KEY &&
      item.localDeviceSource?.origin === origin &&
      item.fingerprint === fingerprint &&
      item.status !== "dismissed",
  );
}

function buildFinding(
  ids: IdSource,
  run: LocalDeviceScanRun,
  pageUrl: string,
  pageTitle: string,
  problem: PublicScanProblemRecord,
  now: string,
  includeScreenshots: boolean,
): FindingRecord {
  const source: LocalDeviceFindingSource = {
    deviceId: run.deviceId,
    runId: run.id,
    problemId: problem.id,
    pageUrl,
    origin: run.origin,
    kind: problem.kind,
    ruleId: problem.ruleId,
    element: problem.element,
    viewport: problem.viewport,
    baselineScreenshot: includeScreenshots ? problem.screenshot : null,
    recheckScreenshot: null,
    highlightBox: problem.highlightBox ?? null,
  };
  const ticket = buildScanFindingTicket({
    kind: problem.kind,
    pageUrl,
    pageTitle,
    description: problem.description,
    viewport: problem.viewport,
    element: problem.element,
    severity: problem.severity,
    localDevice: true,
  });
  const title =
    problem.kind === "launch"
      ? titleForScanProblem(problem, pageTitle, pageUrl, run.origin)
      : ticket.title;
  const screenshot =
    includeScreenshots && problem.screenshot
      ? problem.screenshot.replace(/^data:image\/jpeg;base64,/, "")
      : null;
  return {
    id: ids.next("finding"),
    applicationId: run.applicationId,
    applicationName: run.applicationName,
    environmentId: "local",
    fingerprint: problem.fingerprint,
    title,
    summary: problem.description,
    whyItMatters: whyItMattersForScanProblem(problem),
    nextStep: "Use the fix prompt or Fix in Cursor / Claude Code, then check this page again.",
    severity: problem.severity,
    severitySource: "approved_rule",
    status: "confirmed",
    verification: "confirmed",
    reproducedCount: 1,
    reproductionRate: { failed: 1, observed: 1 },
    reportedTo: null,
    expected: ticket.expected,
    actual: ticket.actual,
    impact: ticket.impact,
    reproSteps: ticket.reproSteps,
    hypothesis: null,
    deployment: null,
    commit: null,
    oracleId: null,
    workflowKey: LOCAL_DEVICE_SCAN_WORKFLOW_KEY,
    assertionSignature: `${problem.kind}:${problem.ruleId}`,
    evidence: screenshot
      ? [
          {
            id: ids.next("evidence"),
            title: "Screenshot",
            detail: `Captured during a local check of ${pageUrl}.`,
            kind: "screenshot",
            fixture: false,
            imageBase64: screenshot,
          },
        ]
      : [],
    fixture: false,
    createdAt: now,
    updatedAt: now,
    history: [{ at: now, label: "Found on this computer.", actor: "launchqa" }],
    findingCategory: findingCategoryForScanProblem(problem),
    classification: "confirmed_defect",
    reproductionStatus: "single_observation",
    redactionStatus: problem.kind === "secret" ? "redacted" : "none",
    localDeviceSource: source,
  };
}

function touchExisting(
  finding: FindingRecord,
  run: LocalDeviceScanRun,
  pageUrl: string,
  problem: PublicScanProblemRecord,
  now: string,
  includeScreenshots: boolean,
  reopen: boolean,
): FindingRecord {
  const source = finding.localDeviceSource
    ? {
        ...finding.localDeviceSource,
        runId: run.id,
        problemId: problem.id,
        pageUrl,
        baselineScreenshot:
          includeScreenshots && problem.screenshot
            ? problem.screenshot
            : finding.localDeviceSource.baselineScreenshot,
        highlightBox: problem.highlightBox ?? finding.localDeviceSource.highlightBox ?? null,
      }
    : null;
  const ticket = buildScanFindingTicket({
    kind: problem.kind,
    pageUrl,
    pageTitle: finding.applicationName || pageUrl,
    description: problem.description,
    viewport: problem.viewport,
    element: problem.element,
    severity: problem.severity,
    localDevice: true,
  });
  const title = problem.kind === "launch" ? finding.title : ticket.title;
  return {
    ...finding,
    status: reopen ? "confirmed" : finding.status,
    verification: "confirmed",
    summary: problem.description,
    title,
    expected: ticket.expected,
    actual: ticket.actual,
    impact: ticket.impact,
    reproSteps: ticket.reproSteps,
    updatedAt: now,
    localDeviceSource: source,
    history: [
      ...finding.history,
      {
        at: now,
        label:
          finding.status === "resolved"
            ? "The same problem showed up again on a local check."
            : "Seen again on a local check.",
        actor: "launchqa",
      },
    ],
  };
}

export type LocalDeviceScanApplyResult = {
  state: QaState;
  findingIds: string[];
  createdFindingIds: string[];
  created: number;
  updated: number;
};

export function applyLocalDeviceScanFindings(
  state: QaState,
  run: LocalDeviceScanRun,
  ids: IdSource,
  now: string,
  options: { includeScreenshots?: boolean } = {},
): LocalDeviceScanApplyResult {
  const includeScreenshots = options.includeScreenshots !== false;
  let findings = [...state.findings];
  const findingIds: string[] = [];
  const createdFindingIds: string[] = [];
  let created = 0;
  let updated = 0;
  for (const page of run.pages) {
    for (const problem of page.problems) {
      const existing = findExistingLocalFinding(findings, run.applicationId, run.origin, problem.fingerprint);
      if (existing) {
        const reopen = existing.status === "resolved";
        const next = touchExisting(existing, run, page.url, problem, now, includeScreenshots, reopen);
        findings = findings.map((item) => (item.id === existing.id ? next : item));
        findingIds.push(next.id);
        updated += 1;
      } else {
        const built = buildFinding(ids, run, page.url, page.title, problem, now, includeScreenshots);
        findings.push(built);
        findingIds.push(built.id);
        createdFindingIds.push(built.id);
        created += 1;
      }
    }
  }
  return {
    state: { ...state, findings },
    findingIds,
    createdFindingIds,
    created,
    updated,
  };
}

export function applyLocalDeviceRecheck(
  state: QaState,
  input: {
    findingId: string;
    outcome: "still_there" | "fixed" | "could_not_check";
    message: string;
    recheckScreenshot: string | null;
    now: string;
  },
): QaState {
  const item = state.findings.find((row) => row.id === input.findingId);
  if (!item || !item.localDeviceSource || !isLocalDeviceFinding(item)) return state;
  const historyLabel =
    input.outcome === "fixed"
      ? "Marked resolved after a re-check found the problem gone."
      : input.outcome === "still_there"
        ? "Re-check found the problem still present."
        : input.message;
  const nextStatus =
    input.outcome === "fixed"
      ? "resolved"
      : input.outcome === "still_there" && item.status === "resolved"
        ? "confirmed"
        : item.status;
  const updated: FindingRecord = {
    ...item,
    status: nextStatus,
    updatedAt: input.now,
    localDeviceSource: {
      ...item.localDeviceSource,
      recheckScreenshot: input.recheckScreenshot ?? item.localDeviceSource.recheckScreenshot,
    },
    history: [...item.history, { at: input.now, label: historyLabel, actor: "launchqa" }],
  };
  return {
    ...state,
    findings: state.findings.map((row) => (row.id === item.id ? updated : row)),
  };
}