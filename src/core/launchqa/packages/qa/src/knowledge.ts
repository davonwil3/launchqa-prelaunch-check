import type { IdSource } from "./ids";
import type { DiscoveryGraph } from "./discovery";
import { attachConfirmingRecording } from "./finding-recordings";
import type { ExecutionRecord } from "./verifier";
import { evaluateGroup, evaluateRetest, findingFingerprint } from "./verifier";
import type { KnowledgeFact, OutboxEvent, QaState } from "./state";

export function enqueueEvent(
  state: QaState,
  ids: IdSource,
  event: Omit<OutboxEvent, "id" | "status">,
): QaState {
  const idempotencyKey = event.idempotencyKey;
  if ((state.outbox ?? []).some((item) => item.idempotencyKey === idempotencyKey)) return state;
  return {
    ...state,
    outbox: [
      { ...event, id: ids.next("outbox"), status: "pending" as const },
      ...(state.outbox ?? []),
    ].slice(0, 200),
  };
}

export function appendActivity(
  state: QaState,
  ids: IdSource,
  event: Omit<QaState["activity"][number], "id">,
): QaState {
  return {
    ...state,
    activity: [
      { ...event, id: ids.next("act") },
      ...state.activity,
    ].slice(0, 100),
  };
}

export function recordObservedDiscovery(
  state: QaState,
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    environmentId: string;
    deploymentId: string | null;
    graph: DiscoveryGraph;
    now: string;
    fixture: boolean;
    organizationId?: string | null;
    sourceRevision?: string | null;
  },
): { state: QaState; factCount: number } {
  const existingApps = state.applications.filter((app) => app.id !== input.applicationId);
  const nextFacts: KnowledgeFact[] = [...state.facts];
  const questions = [...state.questions];
  let created = 0;

  for (const draft of input.graph.facts) {
    const priorIndex = nextFacts.findIndex(
      (fact) =>
        fact.applicationId === input.applicationId &&
        fact.key === draft.key &&
        fact.verificationState !== "stale" &&
        fact.verificationState !== "contradicted",
    );
    const prior = priorIndex >= 0 ? nextFacts[priorIndex] : undefined;
    if (prior && prior.value === draft.value) continue;
    if (prior && prior.value !== draft.value) {
      nextFacts[priorIndex] = { ...prior, verificationState: "contradicted" };
      questions.push({
        id: ids.next("question"),
        applicationId: input.applicationId,
        prompt: `Observed "${draft.key}" changed from "${prior.value}" to "${draft.value}". Which behavior is correct?`,
        factIds: [prior.id],
        createdAt: input.now,
        fixture: input.fixture,
      });
    }
    nextFacts.push({
      id: ids.next("fact"),
      applicationId: input.applicationId,
      organizationId: input.organizationId ?? null,
      environmentId: input.environmentId,
      deploymentId: input.deploymentId,
      type: draft.type,
      key: draft.key,
      value: draft.value,
      provenance: "observed",
      confidence: "observed",
      confidenceClass: "observed",
      environmentApplicability: input.environmentId ? [input.environmentId] : [],
      sourceRevision: input.sourceRevision ?? null,
      lastVerifiedAt: null,
      invalidationReason: null,
      verificationState: "unverified",
      version: prior ? prior.version + 1 : 1,
      evidenceIds: draft.evidenceIds,
      createdAt: input.now,
      fixture: input.fixture,
    });
    created += 1;
  }

  if (input.graph.partial && input.graph.stopReason) {
    questions.push({
      id: ids.next("question"),
      applicationId: input.applicationId,
      prompt: input.graph.stopReason,
      factIds: [],
      createdAt: input.now,
      fixture: input.fixture,
    });
  }

  const edges = [...(state.edges ?? [])];
  const workflows = [...(state.workflows ?? [])];
  const learned: string[] = [];
  for (const draft of input.graph.workflows ?? []) {
    if (workflows.some((item) => item.applicationId === input.applicationId && item.key === draft.key && !item.invalidationReason)) {
      continue;
    }
    const id = ids.next("workflow");
    workflows.push({
      id,
      applicationId: input.applicationId,
      organizationId: input.organizationId ?? null,
      key: draft.key,
      name: draft.name,
      critical: false,
      role: draft.role,
      pathHints: [],
      provenance: "observed",
      environmentApplicability: input.environmentId ? [input.environmentId] : [],
      confidenceClass: "inferred",
      sourceRevision: input.sourceRevision ?? null,
      lastVerifiedAt: null,
      invalidationReason: null,
      version: 1,
      createdAt: input.now,
    });
    learned.push(draft.name);
    const pageFact = nextFacts.find((fact) => fact.key === `page:${draft.page}`);
    if (pageFact) {
      edges.push({
        id: ids.next("edge"),
        applicationId: input.applicationId,
        organizationId: input.organizationId ?? null,
        fromType: "workflow",
        fromId: id,
        toType: "fact",
        toId: pageFact.id,
        relation: "observed_on",
        createdAt: input.now,
      });
    }
    if (draft.role) {
      edges.push({
        id: ids.next("edge"),
        applicationId: input.applicationId,
        organizationId: input.organizationId ?? null,
        fromType: "workflow",
        fromId: id,
        toType: "role",
        toId: draft.role,
        relation: "role_of",
        createdAt: input.now,
      });
    }
  }

  let next = {
    ...state,
    applications: [
      {
        id: input.applicationId,
        name: input.applicationName,
        environmentLabel: input.fixture ? "Staging · fixture" : "Staging",
        connectionStatus: "connected" as const,
        fixture: input.fixture,
      },
      ...existingApps,
    ],
    facts: nextFacts,
    questions,
    edges,
    workflows,
  };
  if (created > 0) {
    next = enqueueEvent(next, ids, {
      eventType: "knowledge.updated",
      target: "activity",
      payload: {
        applicationId: input.applicationId,
        factCount: created,
        rationale: "Observed facts were recorded with evidence. Inference is not an oracle.",
      },
      idempotencyKey: `knowledge.updated:${input.applicationId}:${input.now}:${created}`,
      createdAt: input.now,
    });
  }
  for (const name of learned) {
    next = appendActivity(next, ids, {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "workflow.learned",
      summary: `Learned workflow: ${name}.`,
      detail: "Inferred from an observed form. This is not an approved expected behavior.",
      occurredAt: input.now,
      fixture: input.fixture,
    });
  }
  next = appendActivity(next, ids, {
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    type: "discovery.completed",
    summary: input.graph.partial
      ? `Recorded a partial discovery of ${input.graph.pages.length} pages.`
      : `Recorded ${input.graph.pages.length} observed pages.`,
    detail: input.graph.stopReason ?? "Observed facts are stored separately from any later inference.",
    occurredAt: input.now,
    fixture: input.fixture,
  });
  return { state: next, factCount: created };
}

export function searchFacts(state: QaState, applicationId: string, query: string): KnowledgeFact[] {
  const tokens = query.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 2);
  return state.facts.filter((fact) => {
    if (fact.applicationId !== applicationId) return false;
    if (fact.verificationState === "stale") return false;
    if (tokens.length === 0) return true;
    const haystack = `${fact.key} ${fact.value} ${fact.type}`.toLowerCase();
    return tokens.some((token) => haystack.includes(token));
  });
}

function evidenceIds(execution: ExecutionRecord): string[] {
  return execution.evidence.map((item) => item.id);
}

export function recordExecutions(
  state: QaState,
  ids: IdSource,
  executions: ExecutionRecord[],
  now: string,
): { state: QaState; decisions: ReturnType<typeof evaluateGroup>[] } {
  const groups = new Map<string, ExecutionRecord[]>();
  for (const execution of executions) {
    const fingerprint = findingFingerprint(execution);
    const current = groups.get(fingerprint) ?? [];
    current.push(execution);
    groups.set(fingerprint, current);
  }

  let next = state;
  const decisions: ReturnType<typeof evaluateGroup>[] = [];
  for (const group of groups.values()) {
    const decision = evaluateGroup(group);
    decisions.push(decision);
    const sample = group[0];
    const existing = next.findings.find(
      (finding) =>
        finding.fingerprint === decision.fingerprint &&
        finding.applicationId === sample.applicationId,
    );

    if (!decision.confirm) {
      if (decision.verification === "needs_review" || decision.verification === "evidence_incomplete" || decision.verification === "intermittent") {
        if (!existing) {
          next = {
            ...next,
            findings: [
              ...next.findings,
              candidateFrom(ids, sample, decision, now),
            ],
          };
        }
      }
      continue;
    }

    if (existing && existing.verification === "confirmed") {
      const mergedEvidence = [...existing.evidence];
      for (const item of group.flatMap((execution) => execution.evidence)) {
        if (!mergedEvidence.some((current) => current.id === item.id)) mergedEvidence.push(item);
      }
      next = {
        ...next,
        findings: next.findings.map((finding) =>
          finding.id === existing.id
            ? {
                ...finding,
                reproducedCount: finding.reproducedCount + decision.reproducedCount,
                evidence: mergedEvidence,
                updatedAt: now,
                reproduction: finding.reproduction ?? sample.reproduction ?? null,
                history: [
                  ...finding.history,
                  {
                    at: now,
                    label: `Linked another occurrence. ${decision.reason}`,
                    actor: "verifier",
                  },
                ],
              }
            : finding,
        ),
      };
      continue;
    }

    const confirmed = confirmedFrom(ids, sample, group, decision, now);
    const mergedList = existing
      ? next.findings.map((finding) =>
          finding.id === existing.id ? { ...confirmed, id: existing.id, createdAt: existing.createdAt } : finding,
        )
      : [...next.findings, confirmed];
    const confirmedFinding = mergedList.find((finding) => finding.fingerprint === decision.fingerprint) ?? confirmed;
    next = attachConfirmingRecording({ ...next, findings: mergedList }, confirmedFinding, group);
    next = appendActivity(next, ids, {
      applicationId: sample.applicationId,
      applicationName: sample.applicationName,
      type: "finding.confirmed",
      summary: `Confirmed: ${sample.title}`,
      detail: decision.reason,
      occurredAt: now,
      fixture: sample.fixture,
    });
  }

  return { state: next, decisions };
}

function candidateFrom(
  ids: IdSource,
  sample: ExecutionRecord,
  decision: ReturnType<typeof evaluateGroup>,
  now: string,
): QaState["findings"][number] {
  return {
    id: ids.next("finding"),
    applicationId: sample.applicationId,
    applicationName: sample.applicationName,
    environmentId: sample.environmentId,
    fingerprint: decision.fingerprint,
    title: sample.title,
    summary: decision.reason,
    whyItMatters: "This is not a confirmed defect.",
    nextStep: "Review the evidence before treating this as a bug.",
    severity: decision.severity,
    severitySource: decision.severitySource,
    status: "candidate",
    verification: decision.verification,
    reproducedCount: decision.reproducedCount,
    reproductionRate: decision.reproductionRate,
    reportedTo: null,
    expected: sample.expected,
    actual: sample.actual,
    impact: decision.impact,
    reproSteps: sample.steps,
    hypothesis: null,
    deployment: sample.deploymentId,
    commit: sample.commit,
    oracleId: sample.oracle?.id ?? null,
    workflowKey: sample.workflowKey,
    assertionSignature: sample.assertionSignature,
    evidence: sample.evidence,
    fixture: sample.fixture,
    reproduction: sample.reproduction ?? null,
    createdAt: now,
    updatedAt: now,
    history: [{ at: now, label: decision.reason, actor: "verifier" }],
  };
}

function confirmedFrom(
  ids: IdSource,
  sample: ExecutionRecord,
  group: ExecutionRecord[],
  decision: ReturnType<typeof evaluateGroup>,
  now: string,
): QaState["findings"][number] {
  const evidence = group.flatMap((execution) => execution.evidence);
  return {
    ...candidateFrom(ids, sample, decision, now),
    id: ids.next("finding"),
    summary: sample.actual,
    whyItMatters: decision.impact,
    nextStep: sample.fixture
      ? "This came from the labeled fixture. Retest on a real runner once it is configured."
      : "Retest after a fix. Resolution requires a passing reproduction of this assertion.",
    status: "confirmed",
    verification: "confirmed",
    evidence,
    history: [
      ...group.map((execution) => ({
        at: execution.observedAt,
        label: `Failure in context ${execution.contextId} on ${execution.deploymentId}. Evidence: ${evidenceIds(execution).join(", ") || "none"}.`,
        actor: "verifier",
      })),
      { at: now, label: decision.reason, actor: "verifier" },
    ],
  };
}

export function applyRetestExecution(
  state: QaState,
  ids: IdSource,
  findingId: string,
  execution: ExecutionRecord,
  now: string,
): { state: QaState; reason: string; status: string } {
  const finding = state.findings.find((item) => item.id === findingId);
  if (!finding) return { state, reason: "Finding not found.", status: "not_found" };
  const decision = evaluateRetest(finding, execution);
  if (decision.result === "unchanged") {
    return { state, reason: decision.reason, status: finding.status };
  }
  const status = decision.result === "resolved" ? "resolved" : finding.status === "resolved" ? "reopened" : finding.status;
  const nextFinding = {
    ...finding,
    status: decision.result === "resolved" ? ("resolved" as const) : finding.status === "resolved" ? ("reopened" as const) : finding.status,
    reproducedCount: decision.result === "still_open" ? finding.reproducedCount + 1 : finding.reproducedCount,
    updatedAt: now,
    evidence: execution.evidence.length
      ? [...finding.evidence, ...execution.evidence.filter((item) => !finding.evidence.some((current) => current.id === item.id))]
      : finding.evidence,
    history: [...finding.history, { at: now, label: decision.reason, actor: "verifier" }],
  };
  let next: QaState = {
    ...state,
    findings: state.findings.map((item) => (item.id === finding.id ? nextFinding : item)),
  };
  if (decision.result === "resolved") {
    next = appendActivity(next, ids, {
      applicationId: finding.applicationId,
      applicationName: finding.applicationName,
      type: "finding.resolved",
      summary: `Resolved: ${finding.title}`,
      detail: decision.reason,
      occurredAt: now,
      fixture: finding.fixture,
    });
  }
  return { state: next, reason: decision.reason, status };
}
