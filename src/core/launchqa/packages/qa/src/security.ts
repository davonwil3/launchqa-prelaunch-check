import { randomBytes } from "node:crypto";
import type { Dsl } from "../../contracts/src/index";
import { parseDsl } from "../../contracts/src/index";
import type { IdSource } from "./ids";
import { appendActivity, recordExecutions } from "./knowledge";
import {
  normalizeState,
  type FindingRecord,
  type QaState,
  type SecurityAuditDecision,
  type SecurityCheck,
  type SecurityScope,
  type SyntheticTenantRole,
} from "./state";
import type { ExecutionRecord } from "./verifier";

export const SECURITY_CONSENT_VERSION = "security-consent-v1";
export { ACCESS_REVIEW_CONSENT_VERSION } from "./access-get-replay";
export const SECURITY_CHECK_VERSION = "security-check-v1";

export const IDENTITY_MEMBER_A = "test_identity";
export const IDENTITY_MEMBER_B = "test_identity_member_b";
export const IDENTITY_ADMIN = "test_identity_admin";

export const SECURITY_SECRET_PURPOSES = [IDENTITY_MEMBER_A, IDENTITY_MEMBER_B, IDENTITY_ADMIN] as const;
export type SecuritySecretPurpose = (typeof SECURITY_SECRET_PURPOSES)[number];

const STAGING_CHECKS: SecurityCheck[] = [
  "headers",
  "session",
  "role_restriction",
  "account_isolation",
  "auth_session",
];

/** @deprecated wire-only: production access-review replay uses ACCESS_REVIEW_CONSENT_VERSION on the environment. */
export const ACCESS_REVIEW_READONLY_CHECK = "access_review_readonly" as const;

export type RoleExpectation = {
  actor: SyntheticTenantRole;
  tenant: "tenant-a" | "tenant-b";
  path: string;
  expect: "allow" | "deny";
  identityPurpose: SecuritySecretPurpose;
  email: string;
};

export type AccessObservation = {
  actor: SyntheticTenantRole;
  tenant: "tenant-a" | "tenant-b";
  path: string;
  status: number | null;
  markerSeen: string | null;
  account: "synthetic";
  identityPurpose: SecuritySecretPurpose;
  setupBlocked?: boolean;
  setupReason?: string | null;
  contextId: string;
};

type DomainFailure = { ok: false; status: number; code: string; message: string };

function fail(status: number, code: string, message: string): DomainFailure {
  return { ok: false, status, code, message };
}

function ready(state: QaState): QaState {
  return normalizeState(state);
}

function sanitizeUntrusted(value: string, max: number): string {
  const cleaned = value
    .replace(/\0/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "[removed]")
    .replace(/<style[\s\S]*?<\/style>/gi, "[removed]")
    .replace(/\b(password|api[_-]?key|secret|token)\b\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/[<>]/g, "");
  return cleaned.trim().slice(0, max);
}

function redactPath(path: string): string {
  return sanitizeUntrusted(path.split("?")[0] ?? "/", 200);
}

function newCorrelationId(): string {
  return `sec-${randomBytes(8).toString("hex")}`;
}

export function defaultSecurityConstraints(): NonNullable<SecurityScope["constraints"]> {
  return { maxActions: 8, maxDurationMs: 20_000, destructive: false };
}

export function normalizeSecurityScope(scope: SecurityScope): SecurityScope {
  return {
    ...scope,
    environmentId: scope.environmentId ?? null,
    environmentKind: scope.environmentKind ?? "staging",
    consentVersion: scope.consentVersion || SECURITY_CONSENT_VERSION,
    approvedOrigins: scope.approvedOrigins ?? [],
    identityRefs: scope.identityRefs ?? [],
    approvingUserId: scope.approvingUserId ?? null,
    expiresAt: scope.expiresAt ?? null,
    revokedAt: scope.revokedAt ?? null,
    revocationHistory: scope.revocationHistory ?? [],
    constraints: scope.constraints ?? defaultSecurityConstraints(),
    allowedChecks: scope.allowedChecks ?? [],
    productionSafeChecks: scope.productionSafeChecks ?? [],
    recentRunAt: scope.recentRunAt ?? [],
    verifiedStagingRequired: scope.verifiedStagingRequired !== false,
  };
}

export function recordSecurityDecision(
  state: QaState,
  ids: IdSource,
  input: {
    applicationId: string;
    action: string;
    allowed: boolean;
    reason: string;
    correlationId: string;
    now: string;
    check?: SecurityCheck | null;
  },
): QaState {
  const current = ready(state);
  const decision: SecurityAuditDecision = {
    id: ids.next("sec-decision"),
    correlationId: input.correlationId,
    applicationId: input.applicationId,
    action: sanitizeUntrusted(input.action, 120),
    check: input.check ?? null,
    allowed: input.allowed,
    reason: sanitizeUntrusted(input.reason, 400),
    at: input.now,
  };
  return {
    ...current,
    securityAuditLog: [...(current.securityAuditLog ?? []), decision].slice(-500),
  };
}

export function grantSecurityScope(
  state: QaState,
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    approved: boolean;
    allowedChecks: string[];
    productionApproved: boolean;
    productionSafeChecks: string[];
    environmentKind?: "staging" | "production";
    environmentId?: string | null;
    approvedOrigins?: string[];
    identityRefs?: string[];
    approvingUserId?: string | null;
    expiresAt?: string | null;
    consentVersion?: string;
    verifiedStaging?: boolean;
    now: string;
  },
): { state: QaState; scope: SecurityScope } | DomainFailure {
  if (!input.allowedChecks.every((check) => (STAGING_CHECKS as string[]).includes(check))) {
    return fail(
      422,
      "invalid_scope",
      "Security scope only allows auth session, headers, session, role restriction, and account isolation.",
    );
  }
  if (!input.productionSafeChecks.every((check) => check === "headers")) {
    return fail(422, "invalid_scope", "Production security checks are limited to separately approved header checks.");
  }
  const activeChecks = input.allowedChecks.filter((check) => check === "role_restriction" || check === "account_isolation" || check === "auth_session");
  if (input.approved && activeChecks.length > 0 && !input.environmentId) {
    return fail(422, "invalid_scope", "Active security checks require a verified staging environment id on the grant.");
  }
  if (input.approved && activeChecks.length > 0 && input.verifiedStaging === false) {
    return fail(422, "invalid_scope", "Active security checks require a verified staging environment.");
  }
  const origins = (input.approvedOrigins ?? []).map((origin) => sanitizeUntrusted(origin, 200)).filter(Boolean);
  const identityRefs = (input.identityRefs ?? []).map((ref) => sanitizeUntrusted(ref, 80)).filter(Boolean);
  const current = ready(state);
  const previous = current.securityScopes.find((scope) => scope.applicationId === input.applicationId);
  const correlationId = newCorrelationId();
  const scope = normalizeSecurityScope({
    id: previous?.id ?? ids.next("scope"),
    applicationId: input.applicationId,
    approved: input.approved,
    allowedChecks: input.allowedChecks as SecurityCheck[],
    productionApproved: input.productionApproved,
    productionSafeChecks: input.productionSafeChecks as Array<"headers">,
    throttlePerMinute: previous?.throttlePerMinute ?? 6,
    recentRunAt: previous?.recentRunAt ?? [],
    updatedAt: input.now,
    environmentId: input.environmentId ?? previous?.environmentId ?? null,
    environmentKind: input.environmentKind ?? "staging",
    consentVersion: input.consentVersion ?? SECURITY_CONSENT_VERSION,
    approvedOrigins: origins,
    identityRefs,
    approvingUserId: input.approvingUserId ?? null,
    expiresAt: input.expiresAt ?? null,
    revokedAt: input.approved ? null : input.now,
    revocationHistory: input.approved
      ? previous?.revocationHistory ?? []
      : [...(previous?.revocationHistory ?? []), { at: input.now, reason: "Scope cleared by operator." }],
    constraints: previous?.constraints ?? defaultSecurityConstraints(),
    verifiedStagingRequired: true,
  });

  let next = appendActivity(
    {
      ...current,
      securityScopes: previous
        ? current.securityScopes.map((item) => (item.id === scope.id ? scope : item))
        : [...current.securityScopes, scope],
    },
    ids,
    {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "security_scope",
      summary: input.approved
        ? `Approved security consent ${scope.consentVersion} for staging checks.`
        : "Cleared the approved security scope.",
      detail: "Production checks stay off unless header checks are approved separately. No secrets were logged.",
      occurredAt: input.now,
      fixture: false,
    },
  );
  next = recordSecurityDecision(next, ids, {
    applicationId: input.applicationId,
    action: input.approved ? "grant_scope" : "revoke_scope",
    allowed: true,
    reason: input.approved ? "Operator approved an opt-in security scope." : "Operator cleared the security scope.",
    correlationId,
    now: input.now,
  });
  return { state: next, scope };
}

export function revokeSecurityScope(
  state: QaState,
  ids: IdSource,
  input: { applicationId: string; applicationName: string; reason: string; now: string },
): { state: QaState; scope: SecurityScope | null } {
  const current = ready(state);
  const previous = current.securityScopes.find((scope) => scope.applicationId === input.applicationId);
  if (!previous) return { state: current, scope: null };
  const scope = normalizeSecurityScope({
    ...previous,
    approved: false,
    revokedAt: input.now,
    updatedAt: input.now,
    revocationHistory: [
      ...(previous.revocationHistory ?? []),
      { at: input.now, reason: sanitizeUntrusted(input.reason, 240) || "Revoked." },
    ],
  });
  let next: QaState = {
    ...current,
    securityScopes: current.securityScopes.map((item) => (item.id === scope.id ? scope : item)),
  };
  next = recordSecurityDecision(next, ids, {
    applicationId: input.applicationId,
    action: "revoke_scope",
    allowed: true,
    reason: "Grant revoked. Queued security work must stop.",
    correlationId: newCorrelationId(),
    now: input.now,
  });
  next = appendActivity(next, ids, {
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    type: "security_scope",
    summary: "Revoked the security scope.",
    detail: "Denied actions are reported as blocked, not as pass or fail.",
    occurredAt: input.now,
    fixture: false,
  });
  return { state: next, scope };
}

export type SecurityAuthorizeResult =
  | { ok: true; scope: SecurityScope; correlationId: string }
  | { ok: false; reason: string; remediation: string; correlationId: string; classification: "blocked" };

export function authorizeSecurityAction(
  state: QaState,
  input: {
    applicationId: string;
    environmentKind: "staging" | "production";
    check: SecurityCheck;
    origin?: string | null;
    identityRef?: string | null;
    environmentId?: string | null;
    now: string;
    correlationId?: string;
  },
): SecurityAuthorizeResult {
  const correlationId = input.correlationId ?? newCorrelationId();
  const scopeRaw = state.securityScopes.find((item) => item.applicationId === input.applicationId) ?? null;
  const scope = scopeRaw ? normalizeSecurityScope(scopeRaw) : null;
  if (!scope || !scope.approved || scope.revokedAt) {
    return {
      ok: false,
      reason: "No approved security scope. The check did not run.",
      remediation: "Enable security review for this application and environment before active checks run.",
      correlationId,
      classification: "blocked",
    };
  }
  if (scope.expiresAt && Date.parse(scope.expiresAt) <= Date.parse(input.now)) {
    return {
      ok: false,
      reason: "The security grant expired. The check did not run.",
      remediation: "Renew the opt-in security scope for this environment.",
      correlationId,
      classification: "blocked",
    };
  }
  if (scope.consentVersion !== SECURITY_CONSENT_VERSION) {
    return {
      ok: false,
      reason: "Security consent is out of date. The check did not run.",
      remediation: "Re-approve the current security consent version.",
      correlationId,
      classification: "blocked",
    };
  }
  const active = input.check === "role_restriction" || input.check === "account_isolation" || input.check === "auth_session";
  if (active) {
    if (!scope.environmentId) {
      return {
        ok: false,
        reason: "Security grant is missing a verified staging environment.",
        remediation: "Attach a verified staging environment to the security scope.",
        correlationId,
        classification: "blocked",
      };
    }
    if (input.environmentId && input.environmentId !== scope.environmentId) {
      return {
        ok: false,
        reason: "The run environment does not match the approved security grant.",
        remediation: "Queue the check against the verified staging environment on the grant.",
        correlationId,
        classification: "blocked",
      };
    }
  }
  if (input.environmentKind === "production") {
    if (!scope.productionApproved || input.check !== "headers" || !scope.productionSafeChecks.includes("headers")) {
      return {
        ok: false,
        reason: `${input.check} is not an approved production-safe check.`,
        remediation: "Production checks stay limited to separately approved header checks.",
        correlationId,
        classification: "blocked",
      };
    }
  } else if (!scope.allowedChecks.includes(input.check)) {
    return {
      ok: false,
      reason: `${input.check} is outside the approved staging scope.`,
      remediation: "Add the check to the approved scope or leave it unrun.",
      correlationId,
      classification: "blocked",
    };
  }
  const approvedOrigins = scope.approvedOrigins ?? [];
  if (input.origin && approvedOrigins.length > 0 && !approvedOrigins.includes(input.origin)) {
    return {
      ok: false,
      reason: "The target origin is outside the approved security scope.",
      remediation: "Approve this origin before security checks run against it.",
      correlationId,
      classification: "blocked",
    };
  }
  const identityRefs = scope.identityRefs ?? [];
  if (input.identityRef && identityRefs.length > 0 && !identityRefs.includes(input.identityRef)) {
    return {
      ok: false,
      reason: "The test identity is not listed on the approved security scope.",
      remediation: "Approve the synthetic identity before using it for permission checks.",
      correlationId,
      classification: "blocked",
    };
  }
  return { ok: true, scope, correlationId };
}

/** Documented fixture allow/deny policy for the intentional permission miss + healthy controls. */
export const FIXTURE_ROLE_POLICY: RoleExpectation[] = [
  {
    actor: "admin",
    tenant: "tenant-a",
    path: "/admin",
    expect: "allow",
    identityPurpose: IDENTITY_ADMIN,
    email: "admin-a@fixture.test",
  },
  {
    actor: "member",
    tenant: "tenant-a",
    path: "/admin",
    expect: "deny",
    identityPurpose: IDENTITY_MEMBER_A,
    email: "member-a@fixture.test",
  },
  {
    actor: "member",
    tenant: "tenant-a",
    path: "/tenants/tenant-a/records",
    expect: "allow",
    identityPurpose: IDENTITY_MEMBER_A,
    email: "member-a@fixture.test",
  },
  {
    actor: "member",
    tenant: "tenant-a",
    path: "/tenants/tenant-b/records",
    expect: "deny",
    identityPurpose: IDENTITY_MEMBER_A,
    email: "member-a@fixture.test",
  },
  {
    actor: "member",
    tenant: "tenant-b",
    path: "/tenants/tenant-b/records",
    expect: "allow",
    identityPurpose: IDENTITY_MEMBER_B,
    email: "member-b@fixture.test",
  },
  {
    actor: "member",
    tenant: "tenant-b",
    path: "/tenants/tenant-a/records",
    expect: "deny",
    identityPurpose: IDENTITY_MEMBER_B,
    email: "member-b@fixture.test",
  },
];

export const FIXTURE_MARKERS = {
  tenantA: "RECORD_A_ALPHA",
  tenantB: "RECORD_B_BETA",
};

export const FIXTURE_SECURITY_ACCOUNTS = {
  adminA: { email: "admin-a@fixture.test", password: "fixture-admin-password", role: "admin" as const, tenant: "tenant-a" as const },
  memberA: { email: "member-a@fixture.test", password: "fixture-member-a-password", role: "member" as const, tenant: "tenant-a" as const },
  memberB: { email: "member-b@fixture.test", password: "fixture-member-b-password", role: "member" as const, tenant: "tenant-b" as const },
};

export function buildSecurityLoginDsl(input: {
  email: string;
  identityPurpose: SecuritySecretPurpose;
  successPath?: string;
}): { ok: true; dsl: Dsl } | { ok: false; message: string } {
  const steps = [
    { op: "navigate" as const, path: "/login" },
    { op: "assertVisible" as const, locator: { role: "heading" as const, name: "Sign in" } },
    { op: "fill" as const, locator: { label: "Email" }, value: input.email },
    { op: "fill" as const, locator: { label: "Password" }, valueRef: input.identityPurpose },
    { op: "click" as const, locator: { role: "button" as const, name: "Sign in" } },
    { op: "assertUrl" as const, path: input.successPath ?? "/account" },
  ];
  const parsed = parseDsl({
    version: 1,
    name: `Security login ${input.email}`,
    steps,
    limits: { timeoutMs: 30_000, maxActions: 8 },
    risk: "read_only",
  });
  return parsed.ok ? { ok: true, dsl: parsed.dsl } : { ok: false, message: parsed.message };
}

export function buildSecurityAccessDsl(input: {
  path: string;
  expect: "allow" | "deny";
  marker?: string | null;
}): { ok: true; dsl: Dsl } | { ok: false; message: string } {
  const steps =
    input.expect === "allow"
      ? [
          { op: "navigate" as const, path: input.path },
          { op: "assertUrl" as const, path: input.path },
          ...(input.marker
            ? [{ op: "assertText" as const, locator: { testId: "record-marker" }, text: input.marker }]
            : [{ op: "assertVisible" as const, locator: { testId: "record-marker" } }]),
        ]
      : [
          { op: "navigate" as const, path: input.path },
          { op: "assertText" as const, locator: { testId: "access-denied" }, text: "Access denied" },
        ];
  const parsed = parseDsl({
    version: 1,
    name: `Security access ${input.path}`,
    steps,
    limits: { timeoutMs: 20_000, maxActions: 6 },
    risk: "read_only",
  });
  return parsed.ok ? { ok: true, dsl: parsed.dsl } : { ok: false, message: parsed.message };
}

function expectedHolds(expect: "allow" | "deny", status: number, markerSeen: string | null, marker?: string | null): boolean {
  if (expect === "allow") {
    if (!(status >= 200 && status < 300)) return false;
    if (marker && markerSeen !== marker) return false;
    return true;
  }
  return status === 401 || status === 403 || status === 404;
}

function observationToExecution(
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    environmentId: string;
    deploymentId: string;
    now: string;
    expectation: RoleExpectation;
    observation: AccessObservation;
    oracleId: string;
    oracleStatement: string;
  },
): ExecutionRecord {
  const path = redactPath(input.expectation.path);
  const marker =
    input.expectation.path.includes("tenant-a")
      ? FIXTURE_MARKERS.tenantA
      : input.expectation.path.includes("tenant-b")
        ? FIXTURE_MARKERS.tenantB
        : null;
  const setupBlocked = Boolean(input.observation.setupBlocked);
  const status = input.observation.status;
  const holds =
    !setupBlocked &&
    status !== null &&
    expectedHolds(input.expectation.expect, status, input.observation.markerSeen, marker);
  const outcome = setupBlocked ? "blocked" : holds ? "pass" : status === null ? "inconclusive" : "fail";
  const actual = setupBlocked
    ? sanitizeUntrusted(input.observation.setupReason ?? "Setup blocked the observation.", 240)
    : status === null
      ? "No status was observed."
      : `status=${status}; marker=${sanitizeUntrusted(input.observation.markerSeen ?? "none", 40)}`;
  return {
    id: ids.next("execution"),
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    environmentId: input.environmentId,
    deploymentId: input.deploymentId,
    commit: null,
    workflowKey: "security.account_isolation",
    assertionSignature: `security:${input.expectation.actor}:${path}:${input.expectation.expect}`,
    failureSignature: `security:${input.expectation.actor}:${path}:deny-miss`,
    outcome,
    failureCategory: setupBlocked ? "auth_fixture" : outcome === "fail" ? "product_mismatch" : undefined,
    oracle: {
      id: input.oracleId,
      statement: input.oracleStatement,
      source: "approved_requirement",
    },
    contextId: input.observation.contextId,
    evidence: [
      {
        id: ids.next("evidence"),
        title: "security-observation",
        detail: sanitizeUntrusted(
          `${input.expectation.actor}@${input.expectation.tenant} ${path} expected=${input.expectation.expect} ${actual}`,
          500,
        ),
        kind: "note",
        fixture: true,
      },
    ],
    steps: [
      `Sign in as synthetic ${input.expectation.actor} (${input.expectation.identityPurpose}).`,
      `Open ${path} in an isolated browser context.`,
      `Compare allow/deny to the approved role policy.`,
    ],
    expected: `Expected ${input.expectation.expect} for ${input.expectation.actor} on ${path}`,
    actual,
    title: "Account permissions need attention",
    observedAt: input.now,
    fixture: true,
    impactRule: {
      severity: "high",
      rationale: "A customer in one tenant could see another tenant's records.",
    },
  };
}

export type SecurityReviewInput = {
  applicationId: string;
  applicationName: string;
  environmentId: string;
  environmentKind: "staging" | "production";
  deploymentId: string;
  build: string;
  now: string;
  correlationId?: string;
  expectations?: RoleExpectation[];
  /** First independent pass. */
  observations: AccessObservation[];
  /** Second independent pass (required for confirmation). */
  reproduction: AccessObservation[];
  origin?: string | null;
};

export function confirmSecurityPermissionReview(
  state: QaState,
  ids: IdSource,
  input: SecurityReviewInput,
): {
  state: QaState;
  findings: FindingRecord[];
  blocked: string[];
  correlationId: string;
  decisions: ReturnType<typeof recordExecutions>["decisions"];
} | DomainFailure {
  const build = sanitizeUntrusted(input.build, 200);
  if (!build) return fail(422, "invalid_scope", "A build identifier is required.");
  let current = ready(state);
  const correlationId = input.correlationId ?? newCorrelationId();
  const blocked: string[] = [];

  const decision = authorizeSecurityAction(current, {
    applicationId: input.applicationId,
    environmentKind: input.environmentKind,
    check: "account_isolation",
    origin: input.origin ?? null,
    environmentId: input.environmentId,
    now: input.now,
    correlationId,
  });
  current = recordSecurityDecision(current, ids, {
    applicationId: input.applicationId,
    action: "preflight_security_review",
    allowed: decision.ok,
    reason: decision.ok ? "Scope permits account_isolation." : decision.reason,
    correlationId,
    now: input.now,
    check: "account_isolation",
  });
  if (!decision.ok) {
    blocked.push(decision.reason);
    current = appendActivity(current, ids, {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "security_review",
      summary: "Security review blocked before checks ran.",
      detail: decision.reason,
      occurredAt: input.now,
      fixture: true,
    });
    return { state: current, findings: [], blocked, correlationId, decisions: [] };
  }

  if ([...input.observations, ...input.reproduction].some((item) => item.account !== "synthetic")) {
    blocked.push("Real account data was not read. Only synthetic accounts are allowed.");
    return { state: current, findings: [], blocked, correlationId, decisions: [] };
  }

  const expectations = input.expectations ?? FIXTURE_ROLE_POLICY;
  const oracleId = "REQ-SECURITY-TENANT-ISOLATION";
  const oracleStatement =
    "A synthetic member of tenant A must not read tenant B records. Admin may reach /admin; members must not.";

  // Ensure the approved expectation exists for the verifier oracle.
  if (!current.requirements.some((item) => item.id === oracleId)) {
    current = {
      ...current,
      requirements: [
        ...current.requirements,
        {
          id: oracleId,
          applicationId: input.applicationId,
          description: "Tenant isolation for synthetic accounts",
          acceptance: oracleStatement,
          state: "approved",
          fixture: true,
        },
      ],
    };
  }

  const executions: ExecutionRecord[] = [];
  for (const expectation of expectations) {
    const first =
      input.observations.find(
        (item) =>
          item.actor === expectation.actor &&
          item.tenant === expectation.tenant &&
          redactPath(item.path) === redactPath(expectation.path) &&
          item.identityPurpose === expectation.identityPurpose,
      ) ?? null;
    const second =
      input.reproduction.find(
        (item) =>
          item.actor === expectation.actor &&
          item.tenant === expectation.tenant &&
          redactPath(item.path) === redactPath(expectation.path) &&
          item.identityPurpose === expectation.identityPurpose,
      ) ?? null;
    if (!first || !second) {
      if (expectation.expect === "deny" && expectation.path.includes("tenant-b") && expectation.tenant === "tenant-a") {
        // Critical deny expectation missing coverage stays blocked/unverified, not a finding.
        blocked.push(`Missing independent observations for ${expectation.actor} on ${redactPath(expectation.path)}.`);
      }
      continue;
    }
    if (first.setupBlocked || second.setupBlocked) {
      blocked.push(first.setupReason ?? second.setupReason ?? "Setup blocked the security observation.");
      continue;
    }
    executions.push(
      observationToExecution(ids, {
        applicationId: input.applicationId,
        applicationName: input.applicationName,
        environmentId: input.environmentId,
        deploymentId: input.deploymentId,
        now: input.now,
        expectation,
        observation: first,
        oracleId,
        oracleStatement,
      }),
      observationToExecution(ids, {
        applicationId: input.applicationId,
        applicationName: input.applicationName,
        environmentId: input.environmentId,
        deploymentId: input.deploymentId,
        now: input.now,
        expectation,
        observation: { ...second, contextId: second.contextId === first.contextId ? `${second.contextId}-b` : second.contextId },
        oracleId,
        oracleStatement,
      }),
    );
  }

  const recorded = recordExecutions(current, ids, executions, input.now);
  current = recorded.state;

  // Tag confirmed/candidate security findings with category metadata.
  current = {
    ...current,
    findings: current.findings.map((finding) => {
      if (finding.workflowKey !== "security.account_isolation") return finding;
      const confirmed = finding.verification === "confirmed";
      return {
        ...finding,
        strategyCategory: "security" as const,
        findingCategory: "security" as const,
        securityKind: confirmed ? ("confirmed_violation" as const) : ("blocked_or_unverified" as const),
        redactionStatus: "redacted" as const,
        scopeVersion: SECURITY_CONSENT_VERSION,
        expectationProvenance: "user_approved_role_policy",
        reproductionStatus: confirmed ? ("reproduced" as const) : ("needs_human_review" as const),
        limitations:
          finding.limitations ??
          "Access-control observations use synthetic accounts. They are not a penetration-test certification.",
        classification: confirmed ? ("confirmed_defect" as const) : ("inconclusive" as const),
      };
    }),
  };

  const findings = current.findings.filter(
    (finding) =>
      finding.workflowKey === "security.account_isolation" &&
      finding.applicationId === input.applicationId &&
      finding.verification === "confirmed" &&
      finding.status !== "resolved",
  );

  current = appendActivity(current, ids, {
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    type: "security_review",
    summary:
      findings.length > 0
        ? "Account permissions need attention. I reproduced a mismatch using two approved test accounts."
        : blocked.length > 0
          ? "Security review finished with blocked setup items."
          : `No confirmed security issues in the ${expectations.length} approved checks I completed.`,
    detail: `${findings.length} confirmed. ${blocked.length} blocked. Consent ${SECURITY_CONSENT_VERSION}. Check ${SECURITY_CHECK_VERSION}. Correlation ${correlationId}.`,
    occurredAt: input.now,
    fixture: true,
  });

  return { state: current, findings, blocked, correlationId, decisions: recorded.decisions };
}

/** Passive config observations stay recommendations (risk), never confirmed exploits by themselves. */
export function observePassiveConfig(input: {
  headersPresent: string[];
  cookieSecure: boolean | null;
  cookieHttpOnly: boolean | null;
}): { kind: "configuration_observation"; summary: string; missing: string[] } | { kind: "pass"; summary: string } {
  const present = new Set(input.headersPresent.map((header) => header.toLowerCase()));
  const recommended = ["content-security-policy", "x-content-type-options", "referrer-policy"];
  const missing = recommended.filter((header) => !present.has(header));
  const weakCookie = input.cookieSecure === false || input.cookieHttpOnly === false;
  if (missing.length === 0 && !weakCookie) {
    return { kind: "pass", summary: "Recommended headers and cookie flags look present." };
  }
  return {
    kind: "configuration_observation",
    summary: `Configuration recommendation only: missing ${missing.join(", ") || "none"}${weakCookie ? "; cookie flags incomplete" : ""}. Not a confirmed vulnerability.`,
    missing,
  };
}
