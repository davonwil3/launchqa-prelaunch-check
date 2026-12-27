import type { AppMapFindingRecord } from "./app-map-types";
import type { IdSource } from "./ids";
import { findingFingerprint } from "./fingerprint";
import type { FindingRecord, QaState, WatchBackgroundFindingSource } from "./state";

export const WATCH_BACKGROUND_WORKFLOW_KEY = "watch.background";
export const WATCH_BACKGROUND_HISTORY_LABEL = "Found by background check.";
export const LOGGED_IN_APP_MAP_WORKFLOW_KEY = "logged_in.app_map";
export const LOGGED_IN_APP_MAP_HISTORY_LABEL = "Found during a logged-in app scan.";

export type AppMapFindingsSyncContext = {
  workflowKey: string;
  historyLabel: string;
  whyItMatters: string;
  nextStep: string;
  resolvedLabel: string;
  stillOpenLabel: string;
  activityType: "watch_finding" | "app_map_finding";
};

export const WATCH_APP_MAP_SYNC_CONTEXT: AppMapFindingsSyncContext = {
  workflowKey: WATCH_BACKGROUND_WORKFLOW_KEY,
  historyLabel: WATCH_BACKGROUND_HISTORY_LABEL,
  whyItMatters: "Background checks surface regressions on pages you already mapped.",
  nextStep: "Fix the issue, then re-check the page from Findings.",
  resolvedLabel: "Marked resolved after a background re-check.",
  stillOpenLabel: "Background re-check found the problem still present.",
  activityType: "watch_finding",
};

export const LOGGED_IN_APP_MAP_SYNC_CONTEXT: AppMapFindingsSyncContext = {
  workflowKey: LOGGED_IN_APP_MAP_WORKFLOW_KEY,
  historyLabel: LOGGED_IN_APP_MAP_HISTORY_LABEL,
  whyItMatters:
    "Logged-in scans check approved test accounts, roles, and access between accounts on mapped pages.",
  nextStep: "Fix the issue on staging, then run another logged-in scan to confirm.",
  resolvedLabel: "Marked resolved after a later logged-in scan did not reproduce it.",
  stillOpenLabel: "A later logged-in scan still found the same problem.",
  activityType: "app_map_finding",
};

export function isWatchBackgroundFinding(
  finding: Pick<FindingRecord, "workflowKey" | "watchBackgroundSource">,
): boolean {
  return finding.workflowKey === WATCH_BACKGROUND_WORKFLOW_KEY && finding.watchBackgroundSource != null;
}

function problemIdFor(finding: AppMapFindingRecord): string {
  return `watch-${finding.fingerprint}`;
}

export function applyWatchAppMapFindings(
  state: QaState,
  input: {
    organizationId: string;
    applicationId: string;
    applicationName: string;
    environmentId: string;
    scanId: string;
    pageUrlByRoute: Map<string, string>;
    findings: AppMapFindingRecord[];
    lifecycle: Map<string, AppMapFindingRecord["lifecycle"]>;
    ids: IdSource;
    now: string;
    context?: AppMapFindingsSyncContext;
  },
): QaState {
  const ctx = input.context ?? WATCH_APP_MAP_SYNC_CONTEXT;
  let findings = [...state.findings];
  let activity = [...state.activity];

  for (const item of input.findings) {
    const lifecycle = input.lifecycle.get(item.fingerprint) ?? item.lifecycle;
    const pageUrl = input.pageUrlByRoute.get(item.routePattern) ?? item.routePattern;
    const fingerprint = findingFingerprint({
      kind: item.kind,
      routePattern: item.routePattern,
      ruleId: item.ruleId,
      element: item.viewport,
      message: item.message,
    });
    const source: WatchBackgroundFindingSource = {
      scanId: input.scanId,
      problemId: problemIdFor(item),
      pageUrl,
      environmentId: input.environmentId,
      kind: item.kind,
      ruleId: item.ruleId,
      element: item.viewport,
      viewport: item.viewport,
      routePattern: item.routePattern,
    };
    const existing = findings.find(
      (row) =>
        row.workflowKey === ctx.workflowKey &&
        row.fingerprint === fingerprint &&
        row.watchBackgroundSource?.environmentId === input.environmentId,
    );
    if (lifecycle === "fixed") {
      if (!existing || existing.status === "resolved") continue;
      const updated: FindingRecord = {
        ...existing,
        status: "resolved",
        verification: "confirmed",
        updatedAt: input.now,
        history: [
          ...existing.history,
          { at: input.now, label: ctx.resolvedLabel, actor: "launchqa" },
        ],
      };
      findings = findings.map((row) => (row.id === existing.id ? updated : row));
      continue;
    }
    if (lifecycle === "still_open" || lifecycle === "reopened" || lifecycle === "new") {
      const severity =
        item.kind === "access" || item.kind === "security"
          ? "high"
          : item.ruleId.includes("http")
            ? "high"
            : "medium";
      if (existing) {
        const reopen = existing.status === "resolved";
        const updated: FindingRecord = {
          ...existing,
          status: reopen ? "confirmed" : existing.status,
          summary: item.message,
          updatedAt: input.now,
          history: [
            ...existing.history,
            {
              at: input.now,
              label: lifecycle === "new" ? ctx.historyLabel : ctx.stillOpenLabel,
              actor: "launchqa",
            },
          ],
        };
        findings = findings.map((row) => (row.id === existing.id ? updated : row));
        continue;
      }
      const created: FindingRecord = {
        id: input.ids.next("finding"),
        applicationId: input.applicationId,
        applicationName: input.applicationName,
        environmentId: input.environmentId,
        fingerprint,
        title: item.message.slice(0, 120),
        summary: item.message,
        whyItMatters: ctx.whyItMatters,
        nextStep: ctx.nextStep,
        severity,
        severitySource: "approved_rule",
        status: "confirmed",
        verification: "confirmed",
        reproducedCount: 1,
        reproductionRate: { failed: 1, observed: 1 },
        reportedTo: null,
        expected: "The page behaves as it did when it was last approved.",
        actual: item.message,
        impact: "Visitors on this route may hit the same problem.",
        reproSteps: [`Open ${pageUrl} on ${input.applicationName}.`],
        hypothesis: null,
        deployment: null,
        commit: null,
        oracleId: null,
        workflowKey: ctx.workflowKey,
        assertionSignature: `${item.kind}:${item.ruleId}`,
        evidence: [],
        fixture: false,
        createdAt: input.now,
        updatedAt: input.now,
        history: [{ at: input.now, label: ctx.historyLabel, actor: "launchqa" }],
        findingCategory:
          item.kind === "security" || item.kind === "access" ? "security" : "functional",
        classification: "confirmed_defect",
        reproductionStatus: "single_observation",
        redactionStatus: item.kind === "security" ? "redacted" : "none",
        watchBackgroundSource: source,
      };
      findings.push(created);
      activity.push({
        id: input.ids.next("activity"),
        applicationId: input.applicationId,
        applicationName: input.applicationName,
        type: ctx.activityType,
        summary: created.title,
        detail: ctx.historyLabel,
        occurredAt: input.now,
        fixture: false,
      });
    }
  }

  return { ...state, findings, activity };
}