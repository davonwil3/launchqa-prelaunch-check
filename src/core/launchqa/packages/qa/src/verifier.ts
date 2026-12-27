import { createHash } from "node:crypto";
import type { ExecutionRecording } from "../../contracts/src/recording";
import type { FindingRecord, FindingReproduction, Outcome, Severity } from "./state";

export type Oracle = {
  id: string;
  statement: string;
  source: "approved_requirement" | "deterministic_assertion";
};

export type ExecutionRecord = {
  id: string;
  applicationId: string;
  applicationName: string;
  environmentId: string;
  deploymentId: string;
  commit: string | null;
  workflowKey: string;
  assertionSignature: string;
  failureSignature: string;
  outcome: Outcome;
  failureCategory?:
    | "product_mismatch"
    | "network"
    | "auth_fixture"
    | "selector_drift"
    | "runner"
    | "uncertain_expected"
    | "policy_denial";
  oracle: Oracle | null;
  contextId: string;
  evidence: FindingRecord["evidence"];
  steps: string[];
  expected: string;
  actual: string;
  title: string;
  observedAt: string;
  fixture: boolean;
  impactRule: { severity: Severity; rationale: string } | null;
  role?: string | null;
  viewportLabel?: string | null;
  scenarioVersion?: string | null;
  reproduction?: FindingReproduction | null;
  recording?: ExecutionRecording | null;
};

export type VerificationDecision = {
  fingerprint: string;
  verification: FindingRecord["verification"];
  confirm: boolean;
  reproducedCount: number;
  reproductionRate: { failed: number; observed: number } | null;
  reason: string;
  severity: Severity;
  severitySource: FindingRecord["severitySource"];
  impact: string;
};

export function findingFingerprint(parts: {
  environmentId: string;
  workflowKey: string;
  assertionSignature: string;
  failureSignature: string;
  role?: string | null;
  viewportLabel?: string | null;
  scenarioVersion?: string | null;
}): string {
  const context = [parts.role, parts.viewportLabel, parts.scenarioVersion];
  const fields = [
    parts.environmentId,
    parts.workflowKey,
    parts.assertionSignature,
    parts.failureSignature,
  ];
  if (context.some((item) => item)) {
    fields.push(parts.role ?? "", parts.viewportLabel ?? "", parts.scenarioVersion ?? "");
  }
  return createHash("sha256").update(fields.join("|")).digest("hex").slice(0, 24);
}

function sameContext(group: ExecutionRecord[]): boolean {
  const keys = ["role", "viewportLabel", "scenarioVersion"] as const;
  return keys.every((key) => new Set(group.map((item) => item[key] ?? "")).size === 1);
}

function sameDeployment(group: ExecutionRecord[]): boolean {
  return new Set(group.map((item) => item.deploymentId)).size === 1;
}

export function evaluateGroup(group: ExecutionRecord[]): VerificationDecision {
  const first = group[0];
  const fingerprint = findingFingerprint(first);
  const observed = group.length;
  const fails = group.filter((item) => item.outcome === "fail");
  const passes = group.filter((item) => item.outcome === "pass");
  const rate = { failed: fails.length, observed };

  const base = {
    fingerprint,
    reproducedCount: fails.length,
    reproductionRate: fails.length > 0 && passes.length > 0 ? rate : null,
    severity: first.impactRule?.severity ?? "low",
    severitySource: first.impactRule ? ("approved_rule" as const) : ("unclassified" as const),
    impact: first.impactRule?.rationale ?? "User impact has not been classified by an approved rule.",
  };

  if (passes.length > 0 && fails.length > 0) {
    return {
      ...base,
      verification: "intermittent",
      confirm: false,
      reason: `Pass and fail both occurred (${fails.length}/${observed} observed runs failed). This is intermittent, not a confirmed defect.`,
    };
  }

  if (fails.length === 0) {
    const blocked = group.some((item) => item.outcome === "blocked");
    const inconclusive = group.some((item) =>
      item.outcome === "inconclusive" || item.outcome === "skipped" || item.outcome === "cancelled",
    );
    return {
      ...base,
      verification: "not_a_defect",
      confirm: false,
      reason: blocked
        ? "The run was blocked. A missing permission, fixture, or environment is not a confirmed defect."
        : inconclusive
          ? "The run was inconclusive, skipped, or cancelled. It was not confirmed as a defect."
          : "Assertions passed. No finding was created.",
    };
  }

  const productFails = fails.filter((item) => item.failureCategory === "product_mismatch");
  if (productFails.length !== fails.length) {
    return {
      ...base,
      verification: "not_a_defect",
      confirm: false,
      reason: "The failure is an environment, auth, selector, runner, or policy problem, not a confirmed product defect.",
    };
  }

  if (!first.oracle?.statement || !first.oracle.id) {
    return {
      ...base,
      verification: "needs_review",
      confirm: false,
      reason: "Expected behavior has no approved oracle. The failure stays unconfirmed.",
    };
  }
  if (productFails.some((item) => item.oracle?.id !== first.oracle?.id)) {
    return {
      ...base,
      verification: "needs_review",
      confirm: false,
      reason: "The failing runs do not share one oracle.",
    };
  }
  if (productFails.some((item) => item.evidence.length === 0 || !item.expected || !item.actual)) {
    return {
      ...base,
      verification: "evidence_incomplete",
      confirm: false,
      reason: "A failing run is missing evidence, expected behavior, or the actual observation.",
    };
  }
  if (!sameDeployment(productFails)) {
    return {
      ...base,
      verification: "needs_review",
      confirm: false,
      reason: "The failures are not against the same deployment, so they were not confirmed.",
    };
  }
  if (!sameContext(productFails)) {
    return {
      ...base,
      verification: "needs_review",
      confirm: false,
      reason: "The failures do not share role, viewport, and scenario, so the context is not comparable.",
    };
  }
  const contexts = new Set(productFails.map((item) => item.contextId));
  if (productFails.length < 2 || contexts.size < 2) {
    return {
      ...base,
      verification: "needs_review",
      confirm: false,
      reason: "Only one independent failure was observed. Confirmation needs a second clean-context reproduction.",
    };
  }

  return {
    ...base,
    verification: "confirmed",
    confirm: true,
    reproducedCount: productFails.length,
    reproductionRate: null,
    reason: `Confirmed after ${productFails.length} independent failures against ${productFails[0].deploymentId}.`,
  };
}

export type RetestDecision =
  | { result: "resolved"; reason: string }
  | { result: "still_open"; reason: string }
  | { result: "unchanged"; reason: string };

export function evaluateRetest(
  finding: Pick<FindingRecord, "oracleId" | "assertionSignature" | "workflowKey" | "environmentId" | "status" | "journey">,
  execution: ExecutionRecord,
): RetestDecision {
  if (finding.status === "dismissed") {
    return { result: "unchanged", reason: "A dismissed finding is not resolved by a later run." };
  }
  if (
    execution.environmentId !== finding.environmentId ||
    execution.workflowKey !== finding.workflowKey ||
    execution.assertionSignature !== finding.assertionSignature
  ) {
    return { result: "unchanged", reason: "This run does not exercise the finding's assertion." };
  }
  if (
    finding.journey?.viewportLabel &&
    execution.viewportLabel &&
    finding.journey.viewportLabel !== execution.viewportLabel
  ) {
    return { result: "unchanged", reason: "This run used a different viewport, so it is not a comparable retest." };
  }
  if (finding.journey?.role && execution.role && finding.journey.role !== execution.role) {
    return { result: "unchanged", reason: "This run used a different role, so it is not a comparable retest." };
  }
  if (
    finding.journey?.scenario &&
    execution.scenarioVersion &&
    finding.journey.scenario !== execution.scenarioVersion
  ) {
    return { result: "unchanged", reason: "This run used a different scenario, so it is not a comparable retest." };
  }
  if (!finding.oracleId || execution.oracle?.id !== finding.oracleId) {
    return { result: "unchanged", reason: "The retest does not use the finding's oracle." };
  }
  if (execution.outcome === "pass" && execution.evidence.length > 0) {
    return {
      result: "resolved",
      reason: "A targeted reproduction passed with evidence, so the finding is resolved.",
    };
  }
  if (execution.outcome === "fail" && execution.failureCategory === "product_mismatch") {
    return { result: "still_open", reason: "The targeted reproduction failed again." };
  }
  return {
    result: "unchanged",
    reason: "A skipped, blocked, or missing page does not resolve the finding.",
  };
}
