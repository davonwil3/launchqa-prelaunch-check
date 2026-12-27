import { createHash } from "node:crypto";

export type AccessExpectation = {
  id: string;
  actorRole: string | null;
  tenantLabel: string | null;
  routePattern: string;
  expect: "allow" | "deny";
  approved: boolean;
  inferred: boolean;
};

export type AccountObservation = {
  secretPurpose: string;
  routePattern: string;
  sampleUrl: string;
  statusCode: number | null;
  markers: string[];
};

export type AccessLaneFinding = {
  fingerprint: string;
  ruleId: string;
  routePattern: string;
  message: string;
  severity: "high" | "low";
};

const MARKER_RE = /\bRECORD_[A-Z0-9_]+\b/g;

export function extractRecordMarkers(text: string): string[] {
  return [...new Set(text.match(MARKER_RE) ?? [])];
}

function fingerprint(ruleId: string, routePattern: string, actor: string, target: string): string {
  return createHash("sha256").update([ruleId, routePattern, actor, target].join("|")).digest("hex").slice(0, 24);
}

export function approvedExpectations(expectations: AccessExpectation[]): AccessExpectation[] {
  return expectations.filter((item) => item.approved && !item.inferred);
}

/** Cross-account replay outcomes using only observed URLs and markers. */
export function evaluateAccessExpectations(input: {
  expectations: AccessExpectation[];
  actorPurpose: string;
  actorRole: string | null;
  actorTenant: string | null;
  observation: AccountObservation;
}): AccessLaneFinding[] {
  const findings: AccessLaneFinding[] = [];
  for (const rule of approvedExpectations(input.expectations)) {
    if (rule.routePattern !== input.observation.routePattern) continue;
    if (rule.actorRole && input.actorRole && rule.actorRole !== input.actorRole) continue;
    if (rule.tenantLabel && input.actorTenant && rule.tenantLabel !== input.actorTenant) continue;
    const status = input.observation.statusCode ?? 0;
    const marker = input.observation.markers[0] ?? null;
    if (rule.expect === "deny") {
      const denied = status === 401 || status === 403 || status === 404;
      if (denied && !marker) continue;
      if (denied) continue;
      if (status >= 200 && status < 300 && !marker) {
        findings.push({
          fingerprint: fingerprint("access.needs_review", rule.routePattern, input.actorPurpose, rule.id),
          ruleId: "access.needs_review",
          routePattern: rule.routePattern,
          message: `Needs review: ${input.actorPurpose} received HTTP ${status} on ${rule.routePattern} without a clear deny signal.`,
          severity: "low",
        });
        continue;
      }
      if (status >= 200 && status < 300 && marker) {
        findings.push({
          fingerprint: fingerprint("access.cross_account", rule.routePattern, input.actorPurpose, marker),
          ruleId: "access.cross_account",
          routePattern: rule.routePattern,
          message: `Access review: ${input.actorPurpose} should not see ${rule.routePattern} (saw marker ${marker}).`,
          severity: "high",
        });
      }
    }
  }
  return findings;
}

export function twoPassConfirm(
  first: AccessLaneFinding[],
  second: AccessLaneFinding[],
): AccessLaneFinding[] {
  const secondKeys = new Set(second.map((item) => item.fingerprint));
  return first.filter((item) => secondKeys.has(item.fingerprint));
}