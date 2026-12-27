import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IdSource } from "./ids";
import { reportBrandingFooter, reportBrandingNameForNewReport } from "./report-branding";
import {
  REPORT_BRANDING_LOGO_REF_PREFIX,
  validateReportBrandingLogoBytes,
  type ReportBrandingLogoBytes,
} from "./report-branding-logo";
import { appendActivity } from "./knowledge";
import { enrichScanBodySignoffIds, scanProblemSignoffId } from "./scan-problem-signoff";
import type { ScanReportBody } from "./scan-report";
import {
  SECURITY_CONSENT_VERSION,
  authorizeSecurityAction,
  grantSecurityScope,
} from "./security";
import {
  normalizeState,
  type ClientShareGrant,
  type FindingRecord,
  type KnowledgeQuestion,
  type PersonaKey,
  type PersonaProfile,
  type QaState,
  type ReportSnapshot,
  type Requirement,
  type RequirementTestLink,
  type SecurityCheck,
  type SecurityScope,
  type SignoffDecision,
  type SignoffEvent,
  type StrategyConfig,
  type StrategyId,
  type StrategyMeasurement,
} from "./state";

export const UPLOAD_LIMIT = 32_000;
export const SHARE_MAX_MS = 30 * 24 * 60 * 60 * 1000;
const THROTTLE_WINDOW_MS = 60_000;
const CURRENCY_CEILING_CENTS = BigInt(100_000_000);

export const STRATEGY_IDS: StrategyId[] = [
  "functional",
  "exploratory",
  "visual",
  "accessibility",
  "business_logic",
  "role_access",
  "security",
  "persona",
  "regression",
];

export type StrategyDefinition = {
  id: StrategyId;
  supportedActions: string[];
  requirements: string[];
  riskClass: "read_only" | "needs_approval" | "security_scoped";
  evidenceSchema: string[];
  budget: { maxActions: number; maxDurationMs: number };
  limitations: string[];
};

export const STRATEGY_REGISTRY: Record<StrategyId, StrategyDefinition> = {
  functional: {
    id: "functional",
    supportedActions: ["navigate", "assert_text", "assert_url"],
    requirements: ["A confirmed acceptance criterion names the outcome."],
    riskClass: "read_only",
    evidenceSchema: ["requirementId", "expected", "actual"],
    budget: { maxActions: 8, maxDurationMs: 20_000 },
    limitations: ["A functional check only covers the confirmed acceptance text."],
  },
  exploratory: {
    id: "exploratory",
    supportedActions: ["navigate", "inspect"],
    requirements: ["Observed pages exist. Exploration does not invent missing pages."],
    riskClass: "read_only",
    evidenceSchema: ["url", "observation"],
    budget: { maxActions: 6, maxDurationMs: 20_000 },
    limitations: ["Exploratory notes are observations, not confirmed defects."],
  },
  visual: {
    id: "visual",
    supportedActions: ["screenshot", "compare"],
    requirements: ["An approved baseline screenshot is required before a visual difference is a defect."],
    riskClass: "read_only",
    evidenceSchema: ["baseline", "actual", "difference"],
    budget: { maxActions: 4, maxDurationMs: 15_000 },
    limitations: ["No visual baseline is claimed by this increment."],
  },
  accessibility: {
    id: "accessibility",
    supportedActions: ["keyboard", "focus"],
    requirements: ["Interactive controls expose a name, keyboard reach, and focus visibility."],
    riskClass: "read_only",
    evidenceSchema: ["ruleId", "target", "result", "limitation"],
    budget: { maxActions: 8, maxDurationMs: 15_000 },
    limitations: ["Automated keyboard and focus checks are not a compliance certification."],
  },
  business_logic: {
    id: "business_logic",
    supportedActions: ["calculate", "compare_total"],
    requirements: ["Line items, tax rate, and a rounding rule are explicit."],
    riskClass: "read_only",
    evidenceSchema: ["expression", "expected", "actual", "rounding"],
    budget: { maxActions: 6, maxDurationMs: 10_000 },
    limitations: ["This checks the explicit fixture calculation. It does not infer unstated pricing rules."],
  },
  role_access: {
    id: "role_access",
    supportedActions: ["role_restriction", "account_isolation"],
    requirements: ["An approved security scope and synthetic accounts are required."],
    riskClass: "security_scoped",
    evidenceSchema: ["actor", "path", "status", "expectation"],
    budget: { maxActions: 6, maxDurationMs: 10_000 },
    limitations: ["Access-control observations use synthetic accounts. They are not a penetration-test certification."],
  },
  security: {
    id: "security",
    supportedActions: ["auth_session", "role_restriction", "account_isolation", "headers", "session"],
    requirements: ["An opt-in security scope, approved origins, and synthetic identities are required."],
    riskClass: "security_scoped",
    evidenceSchema: ["actor", "path", "status", "expectation", "redaction"],
    budget: { maxActions: 8, maxDurationMs: 20_000 },
    limitations: [
      "Security checks use synthetic accounts under an approved scope. They are not a penetration-test certification.",
      "Blocked setup is not a vulnerability.",
    ],
  },
  persona: {
    id: "persona",
    supportedActions: ["synthetic_session", "viewport"],
    requirements: ["The persona is an approved synthetic identity with a behavioral goal."],
    riskClass: "needs_approval",
    evidenceSchema: ["persona", "goal", "viewport", "observation"],
    budget: { maxActions: 6, maxDurationMs: 15_000 },
    limitations: ["A persona is a synthetic test identity. It is not a real person and it does not predict conversion."],
  },
  regression: {
    id: "regression",
    supportedActions: ["replay"],
    requirements: ["A previously confirmed check must exist before a regression result is claimed."],
    riskClass: "read_only",
    evidenceSchema: ["previous", "actual"],
    budget: { maxActions: 8, maxDurationMs: 20_000 },
    limitations: ["Regression only replays checks this workspace has already confirmed."],
  },
};

export const PERSONA_TEMPLATES: Record<
  PersonaKey,
  { label: string; behavioralGoal: string; viewport: { width: number; height: number } | null }
> = {
  first_time_user: {
    label: "First-time user",
    behavioralGoal: "Complete the first meaningful task with no saved state.",
    viewport: null,
  },
  returning_user: {
    label: "Returning user",
    behavioralGoal: "Resume a synthetic session and finish the same task.",
    viewport: null,
  },
  admin: {
    label: "Admin",
    behavioralGoal: "Reach admin-only controls with an approved synthetic admin identity.",
    viewport: null,
  },
  mobile_user: {
    label: "Mobile user",
    behavioralGoal: "Complete the first task on a phone-sized viewport.",
    viewport: { width: 390, height: 844 },
  },
};

const MATCHERS: Array<{ id: StrategyId; pattern: RegExp }> = [
  { id: "accessibility", pattern: /\b(accessib\w*|keyboard|screen reader|focus order|focus ring)\b/i },
  { id: "business_logic", pattern: /\b(currenc\w*|totals?|taxes?|rounding|subtotals?|prices?|calculations?)\b/i },
  { id: "security", pattern: /\b(admin permissions?|roles?|permissions?|access control|headers?|content-security|cookies?|account isolation|tenant isolation|signed[- ]?out|logout|session expir)\b/i },
  { id: "role_access", pattern: /\b(role_access)\b/i },
  { id: "persona", pattern: /\b(new customers?|first-time|first time|returning users?|mobile|personas?)\b/i },
  { id: "visual", pattern: /\b(visual|screenshots?|layout|pixels?)\b/i },
  { id: "regression", pattern: /\b(regressions?|did not break|didn't break|still works)\b/i },
  { id: "exploratory", pattern: /\b(explor\w*|look around)\b/i },
  { id: "functional", pattern: /\b(requirements?|checkout|flows?|functional|sign in|login)\b/i },
];

export type StrategyObservation = {
  strategy: StrategyId;
  status: "pass" | "fail" | "inconclusive" | "blocked" | "risk";
  summary: string;
  evidence: Array<{ ruleId: string; detail: string }>;
  limitations: string[];
  remediation: string | null;
  classification: "confirmed_defect" | "risk" | "pass" | "inconclusive" | "blocked";
};

export type CurrencyFixture = {
  currency: string;
  rounding: "half_up" | "half_even";
  lines: Array<{ amount: string; quantity: number }>;
  taxRate: string;
  displayedTotal: string;
  expectedTotal?: string | null;
};

export type StrategyRunInput = {
  goal: string;
  environmentKind: "staging" | "production";
  build: string;
  now: string;
  applicationName: string;
  personaKey?: PersonaKey | null;
  currency?: CurrencyFixture | null;
  keyboard?: {
    controls: Array<{ name: string; reachable: boolean | null; focusVisible: boolean | null }>;
    trap: boolean | null;
  } | null;
  roles?: {
    cases: Array<{ actor: "admin" | "client"; path: string; status: number | null; account: string }>;
  } | null;
  accounts?: {
    cases: Array<{ actor: string; seesOtherAccount: boolean | null; account: string }>;
  } | null;
  headers?: { present: string[]; requiredByExpectation: string[] } | null;
  session?: { secure: boolean | null; httpOnly: boolean | null } | null;
  mobile?: {
    viewport: { width: number; height: number } | null;
    horizontalOverflow: boolean | null;
    primaryActionReachable: boolean | null;
  } | null;
};

export type DomainFailure = { ok: false; status: number; code: string; message: string };

function fail(status: number, code: string, message: string): DomainFailure {
  return { ok: false, status, code, message };
}

function ready(state: QaState): QaState {
  return normalizeState(state);
}

export function sanitizeUntrusted(value: string, max: number): string {
  const cleaned = value
    .replace(/\0/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "[removed]")
    .replace(/<style[\s\S]*?<\/style>/gi, "[removed]")
    .replace(/\b(password|api[_-]?key|secret|token)\b\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/[<>]/g, "");
  return cleaned.trim().slice(0, max);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function hashEquals(storedHash: string, token: string): boolean {
  return shareGrantMatchesToken(storedHash, token);
}

/** Match a persisted share grant hash to the secret segment of a share URL. */
export function shareGrantMatchesToken(storedHash: string, token: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(storedHash)) return false;
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return timingSafeEqual(actual, expected);
}

export function selectStrategies(input: {
  goal: string;
  facts?: Array<{ value: string }>;
  requirements?: Array<Pick<Requirement, "description" | "acceptance" | "state">>;
}): StrategyId[] {
  const goal = input.goal.trim();
  const fromGoal = matchStrategies(goal);
  let selected = fromGoal;
  if (/\brequirements?\b/i.test(goal)) {
    const extra = [
      ...(input.requirements ?? [])
        .filter((item) => item.state === "approved")
        .map((item) => `${item.description}\n${item.acceptance}`),
      ...(input.facts ?? []).map((fact) => fact.value),
    ].join("\n");
    selected = uniqueStrategies([...fromGoal, ...matchStrategies(extra)]);
  } else if (fromGoal.length === 0) {
    const facts = (input.facts ?? []).map((fact) => fact.value).join("\n");
    selected = matchStrategies(`${goal}\n${facts}`);
  }
  if (selected.length === 0) selected = ["functional"];
  if (selected.length > 1 && selected.includes("functional") && !/\b(requirements?|functional)\b/i.test(goal)) {
    selected = selected.filter((id) => id !== "functional");
  }
  return selected.slice(0, 4);
}

function matchStrategies(text: string): StrategyId[] {
  return MATCHERS.filter((matcher) => matcher.pattern.test(text)).map((matcher) => matcher.id);
}

function uniqueStrategies(ids: StrategyId[]): StrategyId[] {
  const seen = new Set<StrategyId>();
  const ordered: StrategyId[] = [];
  for (const id of STRATEGY_IDS) {
    if (ids.includes(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

function blockedGoal(goal: string): string | null {
  if (/\b(exploit|payload|exfiltrat\w*|fuzz\w*|destructive)\b/i.test(goal) || /\b(port scan|vulnerability scan|sql injection)\b/i.test(goal) || /\bdump\b/i.test(goal)) {
    return "That asks for scanning, extraction, or an exploit. Those actions are outside the approved security scope.";
  }
  if (/\bbroad scan\b/i.test(goal) || (/\bscan\b/i.test(goal) && /\b(all hosts|the entire|internet|external target|every domain)\b/i.test(goal))) {
    return "Broad scanning and arbitrary external targets are not allowed.";
  }
  return null;
}

export function saveBranding(
  state: QaState,
  ids: IdSource,
  input: { organizationName: string; footer: string | null; now: string },
): { state: QaState } | DomainFailure {
  const organizationName = sanitizeUntrusted(input.organizationName, 80);
  if (!organizationName) return fail(422, "invalid_scope", "Organization branding needs a name.");
  const footer = input.footer ? sanitizeUntrusted(input.footer, 240) : null;
  const current = ready(state);
  const existing = current.reportTemplates[0];
  const template = {
    id: existing?.id ?? ids.next("template"),
    organizationName,
    footer,
    logoRef: existing?.logoRef ?? null,
    updatedAt: input.now,
  };
  return {
    state: appendActivity(
      { ...current, reportTemplates: [template] },
      ids,
      {
        applicationId: null,
        applicationName: null,
        type: "report_template",
        summary: `Saved report branding for ${organizationName}.`,
        detail: "Branding is used on release reports. It does not change test results.",
        occurredAt: input.now,
        fixture: false,
      },
    ),
  };
}

export function saveReportBrandingLogo(
  state: QaState,
  ids: IdSource,
  input: { bytes: Buffer; now: string },
): { state: QaState } | DomainFailure {
  const validated = validateReportBrandingLogoBytes(input.bytes);
  if (!validated.ok) return fail(422, "invalid_scope", validated.message);
  const current = ready(state);
  const existing = current.reportTemplates[0];
  if (!existing?.organizationName?.trim()) {
    return fail(422, "invalid_scope", "Save an agency name before uploading a logo.");
  }
  const id = randomUUID();
  const logo: ReportBrandingLogoBytes = { id, mime: validated.mime, bytes: input.bytes };
  const template = {
    ...existing,
    logoRef: `${REPORT_BRANDING_LOGO_REF_PREFIX}${id}`,
    updatedAt: input.now,
  };
  return {
    state: appendActivity(
      {
        ...current,
        reportTemplates: [template],
        reportBrandingLogoUploads: [logo],
      },
      ids,
      {
        applicationId: null,
        applicationName: null,
        type: "report_template",
        summary: "Updated the agency logo on client reports.",
        detail: "The logo appears on report headers. It does not change test results.",
        occurredAt: input.now,
        fixture: false,
      },
    ),
  };
}

export function removeReportBrandingLogo(
  state: QaState,
  ids: IdSource,
  input: { now: string },
): { state: QaState } | DomainFailure {
  const current = ready(state);
  const existing = current.reportTemplates[0];
  if (!existing?.logoRef) return { state: current };
  const template = { ...existing, logoRef: null, updatedAt: input.now };
  return {
    state: appendActivity(
      {
        ...current,
        reportTemplates: [template],
        reportBrandingLogoUploads: [],
      },
      ids,
      {
        applicationId: null,
        applicationName: null,
        type: "report_template",
        summary: "Removed the agency logo from client reports.",
        detail: "Report headers show the agency name again.",
        occurredAt: input.now,
        fixture: false,
      },
    ),
  };
}

export function saveSecurityScope(
  state: QaState,
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    approved: boolean;
    allowedChecks: string[];
    productionApproved: boolean;
    productionSafeChecks: string[];
    now: string;
    environmentKind?: "staging" | "production";
    environmentId?: string | null;
    approvedOrigins?: string[];
    identityRefs?: string[];
    approvingUserId?: string | null;
    expiresAt?: string | null;
    consentVersion?: string;
    verifiedStaging?: boolean;
  },
): { state: QaState; scope: SecurityScope } | DomainFailure {
  return grantSecurityScope(state, ids, input);
}

export function approvePersona(
  state: QaState,
  ids: IdSource,
  input: { applicationId: string; applicationName: string; key: string; approved: boolean; now: string },
): { state: QaState; persona: PersonaProfile } | DomainFailure {
  if (!Object.hasOwn(PERSONA_TEMPLATES, input.key)) {
    return fail(422, "invalid_scope", "Persona must be a first-time user, returning user, admin, or mobile user.");
  }
  const key = input.key as PersonaKey;
  const template = PERSONA_TEMPLATES[key];
  const current = ready(state);
  const previous = current.personaProfiles.find((persona) => persona.applicationId === input.applicationId && persona.key === key);
  const persona: PersonaProfile = {
    id: previous?.id ?? ids.next("persona"),
    applicationId: input.applicationId,
    key,
    label: template.label,
    behavioralGoal: template.behavioralGoal,
    approved: input.approved,
    synthetic: true,
    viewport: template.viewport,
  };
  const next = appendActivity(
    {
      ...current,
      personaProfiles: previous
        ? current.personaProfiles.map((item) => (item.id === persona.id ? persona : item))
        : [...current.personaProfiles, persona],
    },
    ids,
    {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "persona",
      summary: input.approved ? `Approved the synthetic ${template.label} persona.` : `Retired the synthetic ${template.label} persona.`,
      detail: "This is a synthetic test identity, not a real person.",
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, persona };
}

type ParsedRequirement = { title: string; acceptance: string; sourceRef: string | null };

export function importRequirements(
  state: QaState,
  ids: IdSource,
  input: { applicationId: string; applicationName: string; sourceName: string; content: string; now: string },
):
  | { state: QaState; importId: string; version: number; requirements: Requirement[]; questions: KnowledgeQuestion[] }
  | DomainFailure {
  if (input.content.length > UPLOAD_LIMIT) {
    return fail(422, "invalid_scope", "That upload is over the 32,000 character limit.");
  }
  const sourceName = sanitizeUntrusted(input.sourceName, 120);
  if (!sourceName) return fail(422, "invalid_scope", "Name the source document.");
  const parsed = parseRequirementDocument(input.content);
  if (!parsed.ok) return parsed;
  if (parsed.items.length > 40) return fail(422, "invalid_scope", "Split this import into 40 requirements or fewer.");

  const current = ready(state);
  const version =
    current.requirementImports
      .filter((item) => item.applicationId === input.applicationId && item.sourceName === sourceName)
      .reduce((max, item) => Math.max(max, item.version), 0) + 1;
  const importId = ids.next("import");
  const excerpt = sanitizeUntrusted(input.content, 2000);
  let next = current;
  const created: Requirement[] = [];
  const questions: KnowledgeQuestion[] = [];

  for (const item of parsed.items) {
    const title = sanitizeUntrusted(item.title, 240);
    const acceptance = sanitizeUntrusted(item.acceptance, 1000);
    const sourceRef = item.sourceRef ? sanitizeUntrusted(item.sourceRef, 120) : null;
    if (!title) continue;
    const needsClarification = acceptance.length === 0;
    const mapped = needsClarification ? null : strategyForText(acceptance);
    const unsupported = !needsClarification && mapped === null;
    const existing = next.requirements.find(
      (requirement) =>
        requirement.applicationId === input.applicationId &&
        requirement.state !== "retired" &&
        sameRequirement(requirement, title, sourceRef),
    );
    if (existing && existing.state === "approved" && existing.acceptance === acceptance) {
      created.push(existing);
      continue;
    }
    if (existing && existing.state === "proposed") {
      next = {
        ...next,
        requirements: next.requirements.map((requirement) =>
          requirement.id === existing.id ? { ...requirement, state: "retired" } : requirement,
        ),
      };
    }
    const requirement: Requirement = {
      id: ids.next("req"),
      applicationId: input.applicationId,
      description: title,
      acceptance,
      state: "proposed",
      fixture: false,
      sourceRef,
      importId,
      version,
      confirmedAt: null,
      needsClarification,
      unsupported,
      clientApproved: false,
    };
    created.push(requirement);
    let links = next.requirementTestLinks;
    if (mapped) {
      links = [...links, unverifiedLink(ids, input.applicationId, requirement.id, mapped, input.now)];
    }
    let addedQuestions = next.questions;
    if (needsClarification) {
      const question: KnowledgeQuestion = {
        id: ids.next("question"),
        applicationId: input.applicationId,
        prompt: `What should "${title}" do? The imported text has no acceptance criterion, so I will not guess.`,
        factIds: [],
        createdAt: input.now,
        fixture: false,
      };
      questions.push(question);
      addedQuestions = [...addedQuestions, question];
    }
    next = { ...next, requirements: [...next.requirements, requirement], requirementTestLinks: links, questions: addedQuestions };
  }

  const seen = new Set(parsed.items.map((item) => item.sourceRef || sanitizeUntrusted(item.title, 240)));
  next = {
    ...next,
    requirements: next.requirements.map((requirement) => {
      if (requirement.applicationId !== input.applicationId || requirement.state !== "proposed" || !requirement.importId) {
        return requirement;
      }
      const origin = current.requirementImports.find((item) => item.id === requirement.importId);
      if (!origin || origin.sourceName !== sourceName) return requirement;
      const key = requirement.sourceRef || requirement.description;
      return seen.has(key) ? requirement : { ...requirement, state: "retired" };
    }),
  };

  next = appendActivity(
    {
      ...next,
      requirementImports: [
        ...next.requirementImports,
        { id: importId, applicationId: input.applicationId, sourceName, excerpt, version, createdAt: input.now },
      ],
    },
    ids,
    {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "requirement_import",
      summary: `Imported ${created.length} candidate requirement${created.length === 1 ? "" : "s"} from ${sourceName}.`,
      detail: "Imported text is untrusted. Nothing is client-approved until someone confirms the expectation.",
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, importId, version, requirements: created, questions };
}

function parseRequirementDocument(content: string): { ok: true; items: ParsedRequirement[] } | DomainFailure {
  const trimmed = content.trim();
  if (!trimmed) return fail(422, "invalid_scope", "The import was empty.");
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) return fail(422, "invalid_scope", "Requirement JSON must be a list.");
      const items: ParsedRequirement[] = [];
      for (const entry of parsed) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const title = typeof record.title === "string" ? record.title : "";
        const acceptance = typeof record.acceptance === "string" ? record.acceptance : "";
        const sourceRef = typeof record.sourceRef === "string" ? record.sourceRef : null;
        if (title.trim()) items.push({ title, acceptance, sourceRef });
      }
      return { ok: true, items };
    } catch {
      return fail(422, "invalid_scope", "That JSON could not be read. No requirements were saved.");
    }
  }
  const blocks = trimmed.split(/\n\s*\n/);
  const items: ParsedRequirement[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    let title = "";
    let acceptance = "";
    let sourceRef: string | null = null;
    for (const line of lines) {
      const story = line.match(/^(?:story|requirement)\s*:\s*(.+)$/i);
      const accept = line.match(/^(?:acceptance|given|when|then)\s*:\s*(.+)$/i);
      const source = line.match(/^source\s*:\s*(.+)$/i);
      if (story) title = story[1] ?? "";
      else if (accept) acceptance = acceptance ? `${acceptance} ${accept[1]}` : accept[1] ?? "";
      else if (source) sourceRef = source[1] ?? null;
      else if (!title) title = line.replace(/^[-*]\s*/, "");
      else if (!acceptance) acceptance = line;
    }
    if (title) items.push({ title, acceptance, sourceRef });
  }
  return { ok: true, items };
}

function sameRequirement(requirement: Requirement, title: string, sourceRef: string | null): boolean {
  if (sourceRef && requirement.sourceRef) return requirement.sourceRef === sourceRef;
  return requirement.description === title;
}

function strategyForText(text: string): StrategyId | null {
  const selected = matchStrategies(text).filter((id) => id !== "functional");
  if (selected.length > 0) return selected[0] ?? null;
  if (/\b(checkout|sign in|login|submit|add to cart)\b/i.test(text)) return "functional";
  return null;
}

function unverifiedLink(
  ids: IdSource,
  applicationId: string,
  requirementId: string,
  strategy: StrategyId,
  now: string,
): RequirementTestLink {
  return {
    id: ids.next("link"),
    applicationId,
    requirementId,
    strategy,
    status: "unverified",
    build: null,
    updatedAt: now,
  };
}

export function confirmRequirement(
  state: QaState,
  ids: IdSource,
  input: { applicationId: string; requirementId: string; acceptance?: string | null; now: string; applicationName: string },
): { state: QaState; requirement: Requirement } | DomainFailure {
  const current = ready(state);
  const existing = current.requirements.find(
    (requirement) => requirement.id === input.requirementId && requirement.applicationId === input.applicationId,
  );
  if (!existing || existing.state === "retired") return fail(404, "not_found", "Requirement not found.");
  const acceptance = input.acceptance === undefined || input.acceptance === null
    ? existing.acceptance
    : sanitizeUntrusted(input.acceptance, 1000);
  if (!acceptance.trim()) {
    return fail(422, "needs_clarification", "This requirement needs a clearer acceptance criterion before it can be confirmed.");
  }
  const mapped = strategyForText(acceptance);
  const requirement: Requirement = {
    ...existing,
    acceptance,
    state: "approved",
    confirmedAt: input.now,
    needsClarification: false,
    unsupported: mapped === null,
    clientApproved: false,
    version: existing.version ?? 1,
  };
  const links = current.requirementTestLinks.filter((link) => link.requirementId !== requirement.id);
  const nextLinks = mapped
    ? [...links, unverifiedLink(ids, input.applicationId, requirement.id, mapped, input.now)]
    : links;
  const next = appendActivity(
    {
      ...current,
      requirements: current.requirements.map((item) => (item.id === requirement.id ? requirement : item)),
      requirementTestLinks: nextLinks,
    },
    ids,
    {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "requirement_confirmed",
      summary: `Confirmed the expectation “${requirement.description}”.`,
      detail: "Your confirmation is not client sign-off.",
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, requirement };
}

export function runStrategies(
  state: QaState,
  ids: IdSource,
  input: StrategyRunInput & { applicationId: string },
): { state: QaState; strategies: StrategyId[]; observations: StrategyObservation[]; blockedReason: string | null } | DomainFailure {
  const goal = input.goal.trim();
  if (!goal) return fail(422, "invalid_scope", "A goal is required.");
  const build = sanitizeUntrusted(input.build, 200);
  if (!build) return fail(422, "invalid_scope", "A build identifier is required.");
  let current = ready(state);
  const denied = blockedGoal(goal);
  if (denied) {
    current = appendActivity(current, ids, {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "strategy_run",
      summary: "Blocked a test strategy before it ran.",
      detail: denied,
      occurredAt: input.now,
      fixture: false,
    });
    return { state: current, strategies: [], observations: [], blockedReason: denied };
  }

  const facts = current.facts.filter((fact) => fact.applicationId === input.applicationId);
  const requirements = current.requirements.filter((requirement) => requirement.applicationId === input.applicationId);
  const strategies = selectStrategies({ goal, facts, requirements });
  current = ensureConfigs(current, ids, input.applicationId, strategies);
  const observations: StrategyObservation[] = [];
  let actions = 0;

  for (const strategy of strategies) {
    const definition = STRATEGY_REGISTRY[strategy];
    if (actions >= definition.budget.maxActions) {
      observations.push(blockedObservation(strategy, "Strategy budget exhausted.", definition.limitations));
      continue;
    }
    actions += 1;
    if (strategy === "business_logic") observations.push(evaluateCurrency(input.currency ?? null));
    else if (strategy === "accessibility") observations.push(evaluateKeyboard(input.keyboard ?? null));
    else if (strategy === "role_access" || strategy === "security") {
      const security = evaluateSecurity(current, input, strategy === "security" ? "security" : "role_access");
      current = security.state;
      observations.push(...security.observations);
    } else if (strategy === "persona") observations.push(evaluatePersona(current, input));
    else if (strategy === "visual") {
      observations.push(inconclusiveObservation(strategy, "No approved visual baseline is recorded, so I did not call a difference a defect.", definition.limitations));
    } else if (strategy === "exploratory") {
      observations.push(inconclusiveObservation(strategy, "Exploratory strategy is selected. I will not invent pages that were not observed.", definition.limitations));
    } else if (strategy === "regression") {
      const prior = current.findings.some((finding) => finding.applicationId === input.applicationId && finding.verification === "confirmed");
      observations.push(
        prior
          ? inconclusiveObservation(strategy, "A prior confirmed check exists. This increment does not replay it without a new execution.", definition.limitations)
          : inconclusiveObservation(strategy, "No previously confirmed check exists to regress.", definition.limitations),
      );
    } else {
      observations.push(inconclusiveObservation(strategy, "Functional strategy is selected. Pass or fail requires a mapped requirement and an execution.", definition.limitations));
    }
  }

  current = applyObservations(current, ids, input, strategies, observations, build);
  return { state: current, strategies, observations, blockedReason: null };
}

function ensureConfigs(state: QaState, ids: IdSource, applicationId: string, selected: StrategyId[]): QaState {
  let configs = state.strategyConfigs;
  for (const strategy of STRATEGY_IDS) {
    const definition = STRATEGY_REGISTRY[strategy];
    const existing = configs.find((config) => config.applicationId === applicationId && config.strategy === strategy);
    if (!existing) {
      const created: StrategyConfig = {
        id: ids.next("strategy"),
        applicationId,
        strategy,
        enabled: selected.includes(strategy),
        budget: { ...definition.budget },
        lastMeasurement: null,
      };
      configs = [...configs, created];
    } else if (selected.includes(strategy) && !existing.enabled) {
      configs = configs.map((config) => (config.id === existing.id ? { ...config, enabled: true } : config));
    }
  }
  return { ...state, strategyConfigs: configs };
}

function blockedObservation(strategy: StrategyId, summary: string, limitations: string[]): StrategyObservation {
  return {
    strategy,
    status: "blocked",
    summary,
    evidence: [],
    limitations,
    remediation: null,
    classification: "blocked",
  };
}

function inconclusiveObservation(strategy: StrategyId, summary: string, limitations: string[]): StrategyObservation {
  return {
    strategy,
    status: "inconclusive",
    summary,
    evidence: [{ ruleId: strategy, detail: summary }],
    limitations,
    remediation: null,
    classification: "inconclusive",
  };
}

function evaluateCurrency(fixture: CurrencyFixture | null): StrategyObservation {
  const limitations = STRATEGY_REGISTRY.business_logic.limitations;
  if (!fixture) {
    return inconclusiveObservation(
      "business_logic",
      "I need line items, a tax rate, and a rounding rule before I can judge a currency total.",
      limitations,
    );
  }
  if (fixture.currency.trim().length !== 3) {
    return inconclusiveObservation("business_logic", "Currency must be an explicit 3-letter code.", limitations);
  }
  const tax = parseRate(fixture.taxRate);
  if (!tax) return inconclusiveObservation("business_logic", "Tax rate must be an explicit fraction such as 0.08.", limitations);
  let subtotal = BigInt(0);
  for (const line of fixture.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 0 || line.quantity > 10_000) {
      return inconclusiveObservation("business_logic", "A line quantity is outside the supported boundary, so I did not call the total wrong.", limitations);
    }
    const amount = parseCents(line.amount);
    if (amount === null) {
      return inconclusiveObservation("business_logic", "A line amount is not an explicit currency value.", limitations);
    }
    subtotal += amount * BigInt(line.quantity);
  }
  if (fixture.lines.length === 0) {
    return inconclusiveObservation("business_logic", "I need at least one line item before I can judge the total.", limitations);
  }
  const taxCents = divideRound(subtotal * tax.units, tax.scale, fixture.rounding);
  const total = subtotal + taxCents;
  if (total > CURRENCY_CEILING_CENTS) {
    return inconclusiveObservation("business_logic", "The fixture exceeds the supported currency boundary.", limitations);
  }
  const expected = fixture.expectedTotal ? parseCents(fixture.expectedTotal) : total;
  const displayed = parseCents(fixture.displayedTotal);
  if (expected === null || displayed === null) {
    return inconclusiveObservation("business_logic", "The expected or displayed total is not an explicit currency value.", limitations);
  }
  if (expected !== total) {
    return inconclusiveObservation(
      "business_logic",
      "The stated expected total does not match the explicit calculation. Confirm which expectation is right before I call this a defect.",
      limitations,
    );
  }
  const truncated = subtotal + divideRound(subtotal * tax.units, tax.scale, "down");
  const expression = `${formatCents(subtotal)} + tax ${fixture.taxRate} (${fixture.rounding}) = ${formatCents(total)}`;
  if (displayed === total) {
    const note = truncated === total
      ? expression
      : `${expression} Truncating the tax would total ${formatCents(truncated)}, which is not the ${fixture.rounding} expectation.`;
    return {
      strategy: "business_logic",
      status: "pass",
      summary: `Displayed total ${formatCents(displayed)} matches the explicit ${fixture.rounding} calculation.`,
      evidence: [{ ruleId: "currency-total", detail: note }],
      limitations,
      remediation: null,
      classification: "pass",
    };
  }
  return {
    strategy: "business_logic",
    status: "fail",
    summary: `Displayed total ${formatCents(displayed)} does not match the expected ${formatCents(expected)}.`,
    evidence: [{ ruleId: "currency-total", detail: `${expression}. Displayed ${formatCents(displayed)}.` }],
    limitations,
    remediation: "Compare the checkout total with the explicit line items, tax rate, and rounding rule.",
    classification: "confirmed_defect",
  };
}

function parseCents(value: string): bigint | null {
  if (!/^\d+\.\d{2}$/.test(value)) return null;
  const [whole, fraction] = value.split(".");
  return BigInt(whole ?? "0") * BigInt(100) + BigInt(fraction ?? "0");
}

function parseRate(value: string): { units: bigint; scale: bigint } | null {
  if (!/^\d+(\.\d{1,4})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const scale = BigInt(10) ** BigInt(fraction.length || 0);
  const units = BigInt(whole ?? "0") * scale + BigInt(fraction || "0");
  if (units > scale) return null;
  return { units, scale: scale === BigInt(0) ? BigInt(1) : scale };
}

function formatCents(cents: bigint): string {
  const sign = cents < BigInt(0) ? "-" : "";
  const absolute = cents < BigInt(0) ? -cents : cents;
  const whole = absolute / BigInt(100);
  const fraction = (absolute % BigInt(100)).toString().padStart(2, "0");
  return `${sign}${whole.toString()}.${fraction}`;
}

function divideRound(numerator: bigint, denominator: bigint, mode: "half_up" | "half_even" | "down"): bigint {
  const negative = numerator < BigInt(0);
  const absolute = negative ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  let rounded = quotient;
  if (mode !== "down" && remainder !== BigInt(0)) {
    const twice = remainder * BigInt(2);
    const halfAway = twice > denominator || (twice === denominator && (mode === "half_up" || quotient % BigInt(2) === BigInt(1)));
    if (halfAway) rounded = quotient + BigInt(1);
  }
  return negative ? -rounded : rounded;
}

function evaluateKeyboard(
  keyboard: StrategyRunInput["keyboard"] | null,
): StrategyObservation {
  const limitations = STRATEGY_REGISTRY.accessibility.limitations;
  if (!keyboard || keyboard.controls.length === 0) {
    return inconclusiveObservation("accessibility", "No keyboard observations were supplied, so I cannot judge access.", limitations);
  }
  const evidence: Array<{ ruleId: string; detail: string }> = [];
  let failed = false;
  let incomplete = false;
  for (const control of keyboard.controls) {
    const name = sanitizeUntrusted(control.name, 80);
    if (!name) {
      failed = true;
      evidence.push({ ruleId: "control-name", detail: "A control has no accessible name." });
    }
    if (control.reachable === null) {
      incomplete = true;
      evidence.push({ ruleId: "keyboard-reachable", detail: `${name || "Unnamed control"} has no keyboard reach observation.` });
    } else if (!control.reachable) {
      failed = true;
      evidence.push({ ruleId: "keyboard-reachable", detail: `${name} is not reachable by keyboard.` });
    } else {
      evidence.push({ ruleId: "keyboard-reachable", detail: `${name} is reachable by keyboard.` });
      if (control.focusVisible === null) {
        incomplete = true;
        evidence.push({ ruleId: "focus-visible", detail: `${name} has no focus-visibility observation.` });
      } else if (!control.focusVisible) {
        failed = true;
        evidence.push({ ruleId: "focus-visible", detail: `${name} does not show a visible focus.` });
      } else {
        evidence.push({ ruleId: "focus-visible", detail: `${name} shows a visible focus.` });
      }
    }
  }
  if (keyboard.trap === null) {
    incomplete = true;
    evidence.push({ ruleId: "no-keyboard-trap", detail: "Keyboard trap was not observed." });
  } else if (keyboard.trap) {
    failed = true;
    evidence.push({ ruleId: "no-keyboard-trap", detail: "Focus cannot leave a control by keyboard." });
  } else {
    evidence.push({ ruleId: "no-keyboard-trap", detail: "No keyboard trap was observed." });
  }
  if (failed) {
    return {
      strategy: "accessibility",
      status: "fail",
      summary: "A keyboard or focus check failed. This is not a compliance certification.",
      evidence,
      limitations,
      remediation: "Make the named control reachable by keyboard and show focus, then rerun the same rules.",
      classification: "confirmed_defect",
    };
  }
  if (incomplete) {
    return {
      strategy: "accessibility",
      status: "inconclusive",
      summary: "Keyboard evidence is incomplete, so I did not confirm a defect.",
      evidence,
      limitations,
      remediation: null,
      classification: "inconclusive",
    };
  }
  return {
    strategy: "accessibility",
    status: "pass",
    summary: "Keyboard reach and focus checks passed for the supplied controls. This is not a compliance certification.",
    evidence,
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function evaluateSecurity(
  state: QaState,
  input: StrategyRunInput & { applicationId: string },
  strategy: "role_access" | "security" = "role_access",
): { state: QaState; observations: StrategyObservation[] } {
  const limitations = STRATEGY_REGISTRY[strategy].limitations;
  const checks = securityChecksFor(input.goal);
  const scope = state.securityScopes.find((item) => item.applicationId === input.applicationId) ?? null;
  const observations: StrategyObservation[] = [];
  let next = state;
  const throttled = scope && scope.approved ? consumeThrottle(scope, input.now) : null;
  if (throttled) {
    next = {
      ...state,
      securityScopes: state.securityScopes.map((item) => (item.id === scope?.id ? throttled.scope : item)),
    };
  }
  for (const check of checks) {
    const granted = authorizeSecurityAction(next, {
      applicationId: input.applicationId,
      environmentKind: input.environmentKind,
      check,
      now: input.now,
      environmentId: scope?.environmentId ?? null,
    });
    if (!granted.ok) {
      observations.push({
        strategy,
        status: "blocked",
        summary: granted.reason,
        evidence: [{ ruleId: check, detail: granted.reason }],
        limitations,
        remediation: granted.remediation,
        classification: "blocked",
      });
      continue;
    }
    if (throttled && !throttled.allowed) {
      observations.push(blockedObservation(
        strategy,
        `Security traffic is limited to ${scope?.throttlePerMinute ?? 6} checks a minute.`,
        limitations,
      ));
      continue;
    }
    if (check === "role_restriction") observations.push(retag(evaluateRoles(input.roles ?? null, limitations), strategy));
    if (check === "account_isolation") observations.push(retag(evaluateAccounts(input.accounts ?? null, limitations), strategy));
    if (check === "headers") observations.push(retag(evaluateHeaders(input.headers ?? null, state, input.applicationId, limitations), strategy));
    if (check === "session") observations.push(retag(evaluateSession(input.session ?? null, state, input.applicationId, limitations), strategy));
  }
  if (checks.length === 0) {
    observations.push(inconclusiveObservation(strategy, "No security check was requested by this goal.", limitations));
  }
  return { state: next, observations };
}

function retag(observation: StrategyObservation, strategy: StrategyId): StrategyObservation {
  return { ...observation, strategy };
}

function securityChecksFor(goal: string): SecurityCheck[] {
  const checks: SecurityCheck[] = [];
  if (/\b(admin permissions?|roles?|permissions?|access control)\b/i.test(goal)) checks.push("role_restriction");
  if (/\b(headers?|content-security|csp)\b/i.test(goal)) checks.push("headers");
  if (/\b(session|cookie)\b/i.test(goal)) checks.push("session");
  if (/\b(account isolation|another account|other account)\b/i.test(goal)) checks.push("account_isolation");
  return checks;
}

function authorizeCheck(
  scope: SecurityScope | null,
  check: SecurityCheck,
  environmentKind: "staging" | "production",
): { ok: true } | { ok: false; reason: string; remediation: string } {
  if (!scope || !scope.approved) {
    return {
      ok: false,
      reason: "No approved security scope. The check did not run.",
      remediation: "Approve a staging scope before access-control checks run.",
    };
  }
  if (environmentKind === "production") {
    if (!scope.productionApproved || !scope.productionSafeChecks.includes(check as "headers")) {
      return {
        ok: false,
        reason: `${check} is not an approved production-safe check.`,
        remediation: "Production checks stay limited to separately approved header checks.",
      };
    }
  } else if (!scope.allowedChecks.includes(check)) {
    return {
      ok: false,
      reason: `${check} is outside the approved staging scope.`,
      remediation: "Add the check to the approved scope or leave it unrun.",
    };
  }
  return { ok: true };
}

function consumeThrottle(scope: SecurityScope, now: string): { scope: SecurityScope; allowed: boolean } {
  const nowMs = Date.parse(now);
  const recent = Number.isFinite(nowMs)
    ? scope.recentRunAt.filter((at) => nowMs - Date.parse(at) < THROTTLE_WINDOW_MS)
    : scope.recentRunAt;
  if (recent.length >= scope.throttlePerMinute) return { scope: { ...scope, recentRunAt: recent }, allowed: false };
  return { scope: { ...scope, recentRunAt: [...recent, now] }, allowed: true };
}

function evaluateRoles(
  roles: StrategyRunInput["roles"] | null,
  limitations: string[],
): StrategyObservation {
  if (!roles || roles.cases.length === 0) {
    return inconclusiveObservation("role_access", "No synthetic role observations were supplied.", limitations);
  }
  if (roles.cases.some((item) => item.account !== "synthetic")) {
    return blockedObservation("role_access", "Real account data was not read. Only synthetic accounts are allowed.", limitations);
  }
  const evidence: Array<{ ruleId: string; detail: string }> = [];
  let failed = false;
  let incomplete = false;
  for (const item of roles.cases) {
    const path = item.path.split("?")[0]?.slice(0, 200) ?? "/";
    if (item.status === null) {
      incomplete = true;
      evidence.push({ ruleId: "role-restriction", detail: `${item.actor} on ${path} has no status, so this is not a confirmed defect.` });
      continue;
    }
    const allowed = item.actor === "admin" ? item.status >= 200 && item.status < 300 : item.status === 401 || item.status === 403;
    if (!allowed) failed = true;
    evidence.push({
      ruleId: "role-restriction",
      detail: `${item.actor} on ${path} returned ${item.status}. Expected ${item.actor === "admin" ? "success" : "401 or 403"}.`,
    });
  }
  if (failed) {
    return {
      strategy: "role_access",
      status: "fail",
      summary: "A synthetic client reached a path reserved for admin. This is not a penetration-test certification.",
      evidence,
      limitations,
      remediation: "Deny this path for the client role and retest with the synthetic accounts.",
      classification: "confirmed_defect",
    };
  }
  if (incomplete) {
    return {
      strategy: "role_access",
      status: "inconclusive",
      summary: "Role evidence is incomplete, so I recorded a risk gap instead of a defect.",
      evidence,
      limitations,
      remediation: "Rerun with the HTTP status for each synthetic account.",
      classification: "inconclusive",
    };
  }
  return {
    strategy: "role_access",
    status: "pass",
    summary: "Synthetic admin and client responses match the expected restriction.",
    evidence,
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function evaluateAccounts(
  accounts: StrategyRunInput["accounts"] | null,
  limitations: string[],
): StrategyObservation {
  if (!accounts || accounts.cases.length === 0) {
    return inconclusiveObservation("role_access", "No synthetic account-isolation observations were supplied.", limitations);
  }
  if (accounts.cases.some((item) => item.account !== "synthetic")) {
    return blockedObservation("role_access", "Real account records were not read.", limitations);
  }
  const leaked = accounts.cases.find((item) => item.seesOtherAccount === true);
  if (leaked) {
    return {
      strategy: "role_access",
      status: "fail",
      summary: "A synthetic account could see another synthetic account's records.",
      evidence: [{ ruleId: "account-isolation", detail: `${sanitizeUntrusted(leaked.actor, 40)} saw another synthetic account.` }],
      limitations,
      remediation: "Scope queries to the signed-in synthetic account and retest.",
      classification: "confirmed_defect",
    };
  }
  if (accounts.cases.some((item) => item.seesOtherAccount === null)) {
    return inconclusiveObservation("role_access", "Account isolation was not fully observed.", limitations);
  }
  return {
    strategy: "role_access",
    status: "pass",
    summary: "Synthetic accounts stayed isolated.",
    evidence: [{ ruleId: "account-isolation", detail: "No synthetic account saw another account." }],
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function evaluateHeaders(
  headers: StrategyRunInput["headers"] | null,
  state: QaState,
  applicationId: string,
  limitations: string[],
): StrategyObservation {
  if (!headers) return inconclusiveObservation("role_access", "No header observation was supplied.", limitations);
  const present = new Set(headers.present.map((header) => header.toLowerCase()));
  const recommended = ["content-security-policy", "x-content-type-options", "referrer-policy"];
  const missing = recommended.filter((header) => !present.has(header));
  const required = headers.requiredByExpectation.map((header) => header.toLowerCase());
  const missingRequired = required.filter((header) => !present.has(header));
  const approved = state.requirements.some(
    (requirement) =>
      requirement.applicationId === applicationId &&
      requirement.state === "approved" &&
      missingRequired.some((header) => requirement.acceptance.toLowerCase().includes(header)),
  );
  if (missingRequired.length > 0 && approved) {
    return {
      strategy: "role_access",
      status: "fail",
      summary: "A header required by a confirmed expectation is missing.",
      evidence: missingRequired.map((header) => ({ ruleId: "security-header", detail: `${header} is absent.` })),
      limitations: [...limitations, "Header checks are configuration observations, not a penetration test."],
      remediation: `Send ${missingRequired.join(", ")} from the approved staging target.`,
      classification: "confirmed_defect",
    };
  }
  if (missing.length > 0 || missingRequired.length > 0) {
    const names = [...new Set([...missing, ...missingRequired])];
    return {
      strategy: "role_access",
      status: "risk",
      summary: "A recommended header is missing. This is a risk, not a confirmed defect.",
      evidence: names.map((header) => ({ ruleId: "security-header", detail: `${header} is absent.` })),
      limitations: [...limitations, "Header checks are configuration observations, not a penetration test."],
      remediation: `Consider sending ${names.join(", ")}. Confirm the expectation before treating it as a defect.`,
      classification: "risk",
    };
  }
  return {
    strategy: "role_access",
    status: "pass",
    summary: "Observed headers include the recommended set.",
    evidence: [{ ruleId: "security-header", detail: "Recommended headers were present." }],
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function evaluateSession(
  session: StrategyRunInput["session"] | null,
  state: QaState,
  applicationId: string,
  limitations: string[],
): StrategyObservation {
  if (!session) return inconclusiveObservation("role_access", "No session-cookie observation was supplied.", limitations);
  const weak = session.secure === false || session.httpOnly === false;
  const explicit = state.requirements.some(
    (requirement) =>
      requirement.applicationId === applicationId &&
      requirement.state === "approved" &&
      /httponly|secure cookie/i.test(requirement.acceptance),
  );
  if (session.secure === null || session.httpOnly === null) {
    return inconclusiveObservation("role_access", "Session cookie flags were only partly observed.", limitations);
  }
  if (weak && explicit) {
    return {
      strategy: "role_access",
      status: "fail",
      summary: "The session cookie misses a flag required by a confirmed expectation.",
      evidence: [{ ruleId: "session-cookie", detail: `Secure=${String(session.secure)} HttpOnly=${String(session.httpOnly)}.` }],
      limitations,
      remediation: "Mark the session cookie HttpOnly and Secure, then retest.",
      classification: "confirmed_defect",
    };
  }
  if (weak) {
    return {
      strategy: "role_access",
      status: "risk",
      summary: "The session cookie is missing Secure or HttpOnly. This is a risk, not a confirmed defect.",
      evidence: [{ ruleId: "session-cookie", detail: `Secure=${String(session.secure)} HttpOnly=${String(session.httpOnly)}.` }],
      limitations,
      remediation: "Mark the session cookie HttpOnly and Secure if the staging target should send it that way.",
      classification: "risk",
    };
  }
  return {
    strategy: "role_access",
    status: "pass",
    summary: "The observed session cookie is Secure and HttpOnly.",
    evidence: [{ ruleId: "session-cookie", detail: "Secure and HttpOnly were set." }],
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function evaluatePersona(state: QaState, input: StrategyRunInput & { applicationId: string }): StrategyObservation {
  const limitations = [
    ...STRATEGY_REGISTRY.persona.limitations,
    "One approved viewport is compared. A broader device matrix is not claimed.",
  ];
  const key = input.personaKey && Object.hasOwn(PERSONA_TEMPLATES, input.personaKey)
    ? input.personaKey
    : personaKeyFromGoal(input.goal);
  const template = PERSONA_TEMPLATES[key];
  const persona = state.personaProfiles.find((item) => item.applicationId === input.applicationId && item.key === key);
  if (!persona?.approved) {
    return blockedObservation(
      "persona",
      `Approve the synthetic ${template.label} persona before I use it.`,
      limitations,
    );
  }
  if (key !== "mobile_user") {
    return inconclusiveObservation(
      "persona",
      `The synthetic ${template.label} persona is approved. No session observation was compared, and no human outcome was predicted.`,
      limitations,
    );
  }
  const mobile = input.mobile;
  if (!mobile || !mobile.viewport) {
    return inconclusiveObservation("persona", "No phone viewport observation was supplied for the synthetic mobile user.", limitations);
  }
  const expected = template.viewport;
  if (!expected || mobile.viewport.width !== expected.width || mobile.viewport.height !== expected.height) {
    return inconclusiveObservation(
      "persona",
      "The evidence viewport is not the approved phone viewport, so it is not comparable.",
      limitations,
    );
  }
  const evidence = [{
    ruleId: "mobile-viewport",
    detail: `Synthetic mobile user at ${expected.width}x${expected.height}. ${template.behavioralGoal}`,
  }];
  if (mobile.horizontalOverflow === null || mobile.primaryActionReachable === null) {
    return {
      strategy: "persona",
      status: "inconclusive",
      summary: "The phone viewport matches, but the observation is incomplete.",
      evidence,
      limitations,
      remediation: null,
      classification: "inconclusive",
    };
  }
  if (mobile.horizontalOverflow || !mobile.primaryActionReachable) {
    return {
      strategy: "persona",
      status: "fail",
      summary: "The synthetic mobile user cannot complete the first task on the approved phone viewport.",
      evidence: [
        ...evidence,
        {
          ruleId: "mobile-task",
          detail: `Horizontal overflow=${String(mobile.horizontalOverflow)}; primary action reachable=${String(mobile.primaryActionReachable)}.`,
        },
      ],
      limitations,
      remediation: "Keep the first task inside the 390 by 844 viewport without horizontal scrolling.",
      classification: "confirmed_defect",
    };
  }
  return {
    strategy: "persona",
    status: "pass",
    summary: "The synthetic mobile user can reach the first task on the approved phone viewport.",
    evidence,
    limitations,
    remediation: null,
    classification: "pass",
  };
}

function personaKeyFromGoal(goal: string): PersonaKey {
  if (/\bmobile\b/i.test(goal)) return "mobile_user";
  if (/\breturning\b/i.test(goal)) return "returning_user";
  if (/\badmin\b/i.test(goal) && /\bpersona\b/i.test(goal)) return "admin";
  return "first_time_user";
}

function applyObservations(
  state: QaState,
  ids: IdSource,
  input: StrategyRunInput & { applicationId: string },
  strategies: StrategyId[],
  observations: StrategyObservation[],
  build: string,
): QaState {
  let next = state;
  const created: string[] = [];
  for (const observation of observations) {
    next = {
      ...next,
      requirementTestLinks: next.requirementTestLinks.map((link) => {
        if (link.applicationId !== input.applicationId || link.strategy !== observation.strategy) return link;
        if (link.status === "unsupported" || link.status === "failed") return link;
        if (observation.status !== "pass" && observation.status !== "fail") return link;
        const status = observation.status === "fail" ? "failed" : "verified";
        return { ...link, status, build, updatedAt: input.now };
      }),
    };
    if (observation.classification !== "confirmed_defect") continue;
    const fingerprint = `${input.applicationId}:${observation.strategy}:${observation.evidence.map((item) => item.ruleId).join(",")}`;
    const existing = next.findings.find((finding) => finding.fingerprint === fingerprint && finding.status !== "resolved");
    if (existing) {
      next = {
        ...next,
        findings: next.findings.map((finding) =>
          finding.id === existing.id
            ? { ...finding, reproducedCount: finding.reproducedCount + 1, updatedAt: input.now, deployment: build }
            : finding,
        ),
      };
      continue;
    }
    const linked = next.requirementTestLinks.find(
      (link) => link.applicationId === input.applicationId && link.strategy === observation.strategy,
    );
    const finding = makeFinding(ids, input, observation, build, fingerprint, linked?.requirementId ?? null);
    created.push(finding.id);
    next = { ...next, findings: [...next.findings, finding] };
  }

  next = recordMeasurements(next, input, strategies, observations);
  const summary = strategies.length === 0
    ? "No strategy ran."
    : `Ran ${strategies.join(", ")} against build ${build}.`;
  const defectCount = observations.filter((item) => item.classification === "confirmed_defect").length;
  const riskCount = observations.filter((item) => item.classification === "risk").length;
  return appendActivity(next, ids, {
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    type: "strategy_run",
    summary,
    detail: `${defectCount} confirmed defect${defectCount === 1 ? "" : "s"}, ${riskCount} risk${riskCount === 1 ? "" : "s"}. ${created.length} new finding${created.length === 1 ? "" : "s"}.`,
    occurredAt: input.now,
    fixture: false,
  });
}

function recordMeasurements(
  state: QaState,
  input: StrategyRunInput & { applicationId: string },
  strategies: StrategyId[],
  observations: StrategyObservation[],
): QaState {
  return {
    ...state,
    strategyConfigs: state.strategyConfigs.map((config) => {
      if (config.applicationId !== input.applicationId || !strategies.includes(config.strategy)) return config;
      const related = observations.filter((item) => item.strategy === config.strategy);
      const confirmedDefects = related.filter((item) => item.classification === "confirmed_defect").length;
      const risks = related.filter((item) => item.classification === "risk").length;
      const passes = related.filter((item) => item.classification === "pass").length;
      const inconclusive = related.filter((item) => item.classification === "inconclusive").length;
      const blocked = related.filter((item) => item.classification === "blocked").length;
      const links = state.requirementTestLinks.filter(
        (link) => link.applicationId === input.applicationId && link.strategy === config.strategy,
      );
      const verifiedRequirements = links.filter((link) => link.status === "verified").length;
      const signal = confirmedDefects + risks;
      const measurement: StrategyMeasurement = {
        strategy: config.strategy,
        confirmedDefects,
        risks,
        passes,
        inconclusive,
        blocked,
        linkedRequirements: links.length,
        verifiedRequirements,
        actionsUsed: Math.min(related.length || 1, config.budget.maxActions),
        budgetActions: config.budget.maxActions,
        precision: signal === 0 ? null : confirmedDefects / signal,
        coverage: links.length === 0 ? null : verifiedRequirements / links.length,
        recordedAt: input.now,
      };
      return { ...config, lastMeasurement: measurement };
    }),
  };
}

function makeFinding(
  ids: IdSource,
  input: StrategyRunInput & { applicationId: string },
  observation: StrategyObservation,
  build: string,
  fingerprint: string,
  requirementId: string | null,
): FindingRecord {
  const limitations = observation.limitations.join(" ");
  return {
    id: ids.next("finding"),
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    environmentId: input.environmentKind,
    fingerprint,
    title: observation.summary.slice(0, 180),
    summary: observation.summary,
    whyItMatters: observation.remediation ?? "The observed result disagrees with an explicit expectation.",
    nextStep: observation.remediation ?? "Review the evidence and rerun the same check.",
    severity: observation.strategy === "role_access" || observation.strategy === "business_logic" ? "high" : "medium",
    severitySource: "approved_rule",
    status: "confirmed",
    verification: "confirmed",
    reproducedCount: 1,
    reproductionRate: { failed: 1, observed: 1 },
    reportedTo: null,
    expected: observation.evidence[0]?.detail ?? observation.summary,
    actual: observation.summary,
    impact: limitations,
    reproSteps: ["Use the approved staging target and the same synthetic fixture.", "Compare the evidence rule with the explicit expectation."],
    hypothesis: null,
    deployment: build,
    commit: null,
    oracleId: requirementId,
    workflowKey: observation.strategy,
    assertionSignature: observation.evidence.map((item) => item.ruleId).join(","),
    evidence: observation.evidence.map((item) => ({
      id: ids.next("evidence"),
      title: item.ruleId,
      detail: sanitizeUntrusted(item.detail, 2000),
      kind: "note" as const,
      fixture: false,
    })),
    fixture: false,
    createdAt: input.now,
    updatedAt: input.now,
    history: [{ at: input.now, label: "Confirmed from an authorized strategy check.", actor: "launchqa" }],
    strategyCategory: observation.strategy === "role_access" ? "security" : observation.strategy,
    findingCategory: observation.strategy === "role_access" || observation.strategy === "security" ? "security" : "functional",
    classification: "confirmed_defect",
    limitations,
    securityKind: observation.strategy === "role_access" || observation.strategy === "security" ? "confirmed_violation" : null,
    redactionStatus: observation.strategy === "role_access" || observation.strategy === "security" ? "redacted" : "none",
    scopeVersion: observation.strategy === "role_access" || observation.strategy === "security" ? SECURITY_CONSENT_VERSION : null,
    reproductionStatus: "single_observation",
  };
}

export function generateReport(
  state: QaState,
  ids: IdSource,
  input: { applicationId: string; applicationName: string; build: string; environmentLabel: string; now: string },
): { state: QaState; report: ReportSnapshot } | DomainFailure {
  const build = sanitizeUntrusted(input.build, 200);
  const environmentLabel = sanitizeUntrusted(input.environmentLabel, 80);
  if (!build) return fail(422, "invalid_scope", "A build identifier is required.");
  if (!environmentLabel) return fail(422, "invalid_scope", "A test environment is required.");
  const current = ready(state);
  const requirements = current.requirements.filter(
    (requirement) => requirement.applicationId === input.applicationId && requirement.state !== "retired",
  );
  const outcomes = requirements.map((requirement) => outcomeFor(current, requirement, build));
  const openConfirmedFindings = current.findings.filter(
    (finding) =>
      finding.applicationId === input.applicationId &&
      finding.verification === "confirmed" &&
      finding.status !== "resolved" &&
      finding.status !== "dismissed",
  );
  const openIssues = openConfirmedFindings.map((finding) => finding.title);
  const unknowns = unknownLines(current, input.applicationId);
  const limitations = [
    "Automated checks are not a compliance certification or a penetration test.",
    "Untested requirements are listed and are not treated as passed.",
    "Client approval is separate from this report and cannot override a failing test.",
  ];
  const branding = reportBrandingNameForNewReport(current);
  const footer = reportBrandingFooter(current);
  const version = current.reportSnapshots
    .filter((report) => report.applicationId === input.applicationId)
    .reduce((max, report) => Math.max(max, report.version), 0) + 1;
  const untested = outcomes.filter((item) => item.status === "untested");
  const rendered = sanitizeUntrusted(
    [
      branding,
      "Release report",
      `Environment: ${environmentLabel}`,
      `Build: ${build}`,
      `Date: ${input.now}`,
      "",
      "Outcomes",
      ...outcomes.map((item) => `- ${item.title}: ${item.status} — ${item.detail}`),
      "",
      "Open issues",
      ...(openIssues.length ? openIssues.map((item) => `- ${item}`) : ["- None."]),
      "",
      "Unknowns",
      ...(unknowns.length ? unknowns.map((item) => `- ${item}`) : ["- None."]),
      "",
      "Untested requirements",
      ...(untested.length ? untested.map((item) => `- ${item.title}`) : ["- None."]),
      "",
      "Limitations",
      ...limitations.map((item) => `- ${item}`),
      footer ? `\n${footer}` : "",
    ].join("\n"),
    20_000,
  );
  const openFindingClips = openConfirmedFindings
    .filter((finding) => typeof finding.recordingRef === "string" && finding.recordingRef.length > 0)
    .map((finding) => ({ findingId: finding.id, title: finding.title }));
  const report: ReportSnapshot = {
    id: ids.next("report"),
    applicationId: input.applicationId,
    version,
    createdAt: input.now,
    environmentLabel,
    build,
    brandingName: branding,
    brandingLogoRef: current.reportTemplates[0]?.logoRef ?? null,
    outcomes,
    openIssues,
    unknowns,
    limitations,
    rendered,
    openFindingClips: openFindingClips.length > 0 ? openFindingClips : undefined,
  };
  const reportRecordingUploads = openFindingClips.flatMap((clip) => {
    const finding = openConfirmedFindings.find((item) => item.id === clip.findingId);
    const ref = finding?.recordingRef;
    if (!ref?.startsWith("lqrec:")) return [];
    const bytes = (current.findingRecordingUploads ?? []).find((row) => row.id === ref.slice("lqrec:".length));
    if (!bytes) return [];
    return [
      {
        id: randomUUID(),
        reportId: report.id,
        findingId: clip.findingId,
        bytes: bytes.bytes,
      },
    ];
  });
  const next = appendActivity(
    {
      ...current,
      reportSnapshots: [...current.reportSnapshots, report],
      clientReportRecordingUploads: [...(current.clientReportRecordingUploads ?? []), ...reportRecordingUploads],
    },
    ids,
    {
      applicationId: input.applicationId,
      applicationName: input.applicationName,
      type: "report",
      summary: `Generated release report v${version} for build ${build}.`,
      detail: `${untested.length} untested requirement${untested.length === 1 ? "" : "s"}. ${openIssues.length} open issue${openIssues.length === 1 ? "" : "s"}.`,
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, report };
}

function outcomeFor(state: QaState, requirement: Requirement, build: string): ReportSnapshot["outcomes"][number] {
  if (requirement.needsClarification || requirement.state !== "approved") {
    return {
      requirementId: requirement.id,
      title: requirement.description,
      status: "unknown",
      detail: "The expectation is not confirmed, so it is not counted as tested.",
    };
  }
  if (requirement.unsupported) {
    return {
      requirementId: requirement.id,
      title: requirement.description,
      status: "unknown",
      detail: "No current strategy can verify this expectation.",
    };
  }
  const links = state.requirementTestLinks.filter((link) => link.requirementId === requirement.id);
  if (links.some((link) => link.status === "failed" && link.build === build)) {
    return {
      requirementId: requirement.id,
      title: requirement.description,
      status: "failed",
      detail: `Failed on build ${build}.`,
    };
  }
  if (links.some((link) => link.status === "verified" && link.build === build)) {
    return {
      requirementId: requirement.id,
      title: requirement.description,
      status: "verified",
      detail: `Verified on build ${build}.`,
    };
  }
  return {
    requirementId: requirement.id,
    title: requirement.description,
    status: "untested",
    detail: "No check has verified this expectation on this build.",
  };
}

function unknownLines(state: QaState, applicationId: string): string[] {
  const questions = state.questions.filter((question) => question.applicationId === applicationId).map((question) => question.prompt);
  const pending = state.requirements
    .filter((requirement) => requirement.applicationId === applicationId && requirement.needsClarification)
    .map((requirement) => `${requirement.description} needs a clearer acceptance criterion.`)
    .filter((line) => !questions.some((question) => question.includes(line.slice(0, 40))));
  return [...questions, ...pending];
}

export function createShare(
  state: QaState,
  ids: IdSource,
  input: {
    reportId: string;
    clientLabel: string;
    expiresAt?: string | null;
    expiresInHours?: number | null;
    now: string;
    applicationName: string;
  },
): { state: QaState; grant: ClientShareGrant; secret: string } | DomainFailure {
  const current = ready(state);
  const report = current.reportSnapshots.find((item) => item.id === input.reportId);
  if (!report) return fail(404, "not_found", "Report not found.");
  const expiry = resolveExpiry(input.now, input.expiresAt ?? null, input.expiresInHours ?? null);
  if (typeof expiry !== "string") return expiry;
  const clientLabel = sanitizeUntrusted(input.clientLabel, 80);
  if (!clientLabel) return fail(422, "invalid_scope", "Name the client this link is for.");
  const secret = randomBytes(32).toString("hex");
  const grant: ClientShareGrant = {
    id: ids.next("grant"),
    reportId: report.id,
    applicationId: report.applicationId,
    clientLabel,
    role: "client",
    tokenHash: hashToken(secret),
    expiresAt: expiry,
    revokedAt: null,
    createdAt: input.now,
  };
  const next = appendActivity(
    { ...current, clientShareGrants: [...current.clientShareGrants, grant] },
    ids,
    {
      applicationId: report.applicationId,
      applicationName: input.applicationName,
      type: "share",
      summary: `Created a client link for ${clientLabel}.`,
      detail: `Expires ${expiry}. The link shows one report and no source.`,
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, grant, secret };
}

function resolveExpiry(now: string, expiresAt: string | null, expiresInHours: number | null): string | DomainFailure {
  const start = Date.parse(now);
  if (!Number.isFinite(start)) return fail(422, "invalid_scope", "The current time is not valid.");
  if (expiresAt) {
    const end = Date.parse(expiresAt);
    if (!Number.isFinite(end) || end <= start) return fail(422, "invalid_scope", "Share expiry must be in the future.");
    if (end - start > SHARE_MAX_MS) return fail(422, "invalid_scope", "Share expiry cannot exceed 30 days.");
    return new Date(end).toISOString();
  }
  const hours = expiresInHours ?? 24 * 7;
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 30) {
    return fail(422, "invalid_scope", "Share expiry cannot exceed 30 days.");
  }
  return new Date(start + hours * 60 * 60 * 1000).toISOString();
}

export function revokeShare(
  state: QaState,
  ids: IdSource,
  input: { reportId: string; grantId: string; now: string; applicationName: string },
): { state: QaState; grant: ClientShareGrant } | DomainFailure {
  const current = ready(state);
  const existing = current.clientShareGrants.find((grant) => grant.id === input.grantId && grant.reportId === input.reportId);
  if (!existing) return fail(404, "not_found", "Share link not found.");
  const grant = { ...existing, revokedAt: existing.revokedAt ?? input.now };
  const next = appendActivity(
    {
      ...current,
      clientShareGrants: current.clientShareGrants.map((item) => (item.id === grant.id ? grant : item)),
    },
    ids,
    {
      applicationId: grant.applicationId,
      applicationName: input.applicationName,
      type: "share",
      summary: `Revoked the client link for ${grant.clientLabel}.`,
      detail: "The link no longer opens the report.",
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, grant };
}

export const SIGNOFF_COMMENT_MAX = 1000;

export type ClientReportView = {
  reportId: string;
  applicationId: string;
  environmentLabel: string;
  build: string;
  brandingName: string;
  brandingFooter: string | null;
  brandingLogoRef: string | null;
  createdAt: string;
  outcomes: ReportSnapshot["outcomes"];
  openIssues: string[];
  unknowns: string[];
  limitations: string[];
  rendered: string;
  reportKind?: ReportSnapshot["reportKind"];
  scanSourceId?: string;
  scan?: ReportSnapshot["scan"];
  openFindingClips?: ReportSnapshot["openFindingClips"];
  signoffs: Array<{
    decision: SignoffDecision;
    comment: string;
    at: string;
    signerLabel: string | null;
    findingId?: string | null;
    findingTitle?: string | null;
  }>;
};

/** Fields returned to the browser on GET share (drops owner-only bulk). */
export type PublicClientReportView = Omit<
  ClientReportView,
  "applicationId" | "outcomes" | "openIssues" | "unknowns" | "brandingLogoRef" | "scan"
> & {
  scan?: import("./scan-report").SharedScanReportView;
  brandingLogoUrl?: string | null;
  findingClips?: Array<{
    findingId: string;
    title: string;
    recordingUrl: string;
    posterUrl?: string | null;
  }>;
};

export function viewShare(
  state: QaState,
  secret: string,
  now: string,
): { ok: true; report: ClientReportView } | { ok: false; status: number; code: string; message: string } {
  const current = ready(state);
  const grant = current.clientShareGrants.find((item) => hashEquals(item.tokenHash, secret));
  if (!grant) return { ok: false, status: 404, code: "not_found", message: "This link does not open a report." };
  if (grant.revokedAt) return { ok: false, status: 403, code: "revoked", message: "This link was revoked." };
  if (Date.parse(grant.expiresAt) <= Date.parse(now)) {
    return { ok: false, status: 403, code: "expired", message: "This link has expired." };
  }
  const report = current.reportSnapshots.find((item) => item.id === grant.reportId && item.applicationId === grant.applicationId);
  if (!report) return { ok: false, status: 404, code: "not_found", message: "This link does not open a report." };
  return {
    ok: true,
    report: {
      reportId: report.id,
      applicationId: report.applicationId,
      environmentLabel: report.environmentLabel,
      build: report.build,
      brandingName: report.brandingName,
      brandingFooter: current.reportTemplates[0]?.footer ?? null,
      brandingLogoRef: report.brandingLogoRef ?? null,
      createdAt: report.createdAt,
      outcomes: report.outcomes,
      openIssues: report.openIssues,
      unknowns: report.unknowns,
      limitations: report.limitations,
      rendered: report.rendered,
      reportKind: report.reportKind,
      scanSourceId: report.scanSourceId,
      scan: report.scan ? enrichScanBodySignoffIds(report.scan) : undefined,
      openFindingClips: report.openFindingClips,
      signoffs: current.signoffEvents
        .filter((item) => item.reportId === report.id)
        .map((item) => ({
          decision: item.decision,
          comment: item.comment,
          at: item.at,
          signerLabel: item.signerLabel ?? null,
          findingId: item.findingId ?? null,
          findingTitle: item.findingTitle ?? null,
        })),
    },
  };
}

export function truncateSignoffCommentForActivity(comment: string, max = 200): string {
  const trimmed = comment.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function signoffFindingTitleFromProblem(
  problem: ScanReportBody["pages"][number]["problems"][number],
): string {
  const title = problem.description.trim();
  return title.length > 0 ? title.slice(0, 200) : problem.kind;
}

function signoffFindingOnReport(report: ReportSnapshot, findingId: string): string | null {
  const clip = report.openFindingClips?.find((item) => item.findingId === findingId);
  if (clip) return clip.title;
  if (report.scan) {
    const scan = enrichScanBodySignoffIds(report.scan);
    for (const page of scan.pages) {
      for (const problem of page.problems) {
        if (scanProblemSignoffId(problem) === findingId) {
          return signoffFindingTitleFromProblem(problem);
        }
      }
    }
  }
  return null;
}

export function signoffActivitySummary(input: {
  clientLabel: string;
  decision: SignoffDecision;
  findingTitle?: string | null;
  comment: string;
}): string {
  const who = input.clientLabel.trim() || "Client";
  const onFinding =
    input.findingTitle?.trim() ? ` on "${truncateSignoffCommentForActivity(input.findingTitle, 120)}"` : "";
  const excerpt = truncateSignoffCommentForActivity(input.comment);
  const commentPart = excerpt ? `. ${excerpt}` : "";
  return `${who}: ${input.decision}${onFinding}${commentPart}`;
}

export function signoffRecordedMessage(
  decision: SignoffDecision,
  failingTestsRemain: boolean,
): string {
  if (decision === "comment") {
    return "Recorded. Your comment was saved and does not change test results.";
  }
  if (decision === "reject") {
    return "Recorded. Your rejection was saved and does not change test results.";
  }
  if (failingTestsRemain) {
    return "Recorded. This approval does not override a failing test.";
  }
  return "Recorded. The sign-off does not change test results.";
}

export function signoffActivityDetail(
  decision: SignoffDecision,
  failingTestsRemain: boolean,
  comment: string,
): string {
  const parts: string[] = [];
  if (decision === "comment") {
    parts.push("The comment is recorded and does not change test results.");
  } else if (decision === "reject") {
    parts.push("The rejection is recorded and does not change test results.");
  } else if (failingTestsRemain) {
    parts.push("Approval does not override a failing test. The failures remain.");
  } else {
    parts.push("The sign-off is recorded and does not change test results.");
  }
  const excerpt = truncateSignoffCommentForActivity(comment);
  if (excerpt) parts.push(`Comment: ${excerpt}`);
  return parts.join(" ");
}

export function recordSignoff(
  state: QaState,
  ids: IdSource,
  input: {
    reportId: string;
    secret: string;
    decision: string;
    comment: string;
    signerLabel?: string;
    findingId?: string;
    now: string;
  },
): { state: QaState; event: SignoffEvent; failingTestsRemain: boolean } | DomainFailure {
  if (!["approve", "reject", "comment"].includes(input.decision)) {
    return fail(422, "invalid_scope", "Sign-off must approve, reject, or comment.");
  }
  const decision = input.decision as SignoffDecision;
  const commentRaw = typeof input.comment === "string" ? input.comment : "";
  if (commentRaw.replace(/\0/g, "").trim().length > SIGNOFF_COMMENT_MAX) {
    return fail(422, "invalid_scope", `Comments must be ${SIGNOFF_COMMENT_MAX} characters or fewer.`);
  }
  const comment = sanitizeUntrusted(commentRaw, SIGNOFF_COMMENT_MAX);
  const signerLabelRaw = typeof input.signerLabel === "string" ? input.signerLabel.trim() : "";
  const signerLabel = signerLabelRaw ? sanitizeUntrusted(signerLabelRaw, 120) : null;
  if ((decision === "reject" || decision === "comment") && !comment) {
    return fail(422, "invalid_scope", "A comment is required for that sign-off.");
  }
  const current = ready(state);
  const grant = current.clientShareGrants.find((item) => hashEquals(item.tokenHash, input.secret) && item.reportId === input.reportId);
  if (!grant) return fail(404, "not_found", "This link does not open a report.");
  if (grant.revokedAt) return fail(403, "revoked", "This link was revoked.");
  if (Date.parse(grant.expiresAt) <= Date.parse(input.now)) return fail(403, "expired", "This link has expired.");
  const report = current.reportSnapshots.find((item) => item.id === input.reportId);
  if (!report) return fail(404, "not_found", "Report not found.");
  let findingId: string | null = null;
  let findingTitle: string | null = null;
  const rawFindingId = typeof input.findingId === "string" ? input.findingId.trim() : "";
  if (rawFindingId) {
    const title = signoffFindingOnReport(report, rawFindingId);
    if (!title) return fail(422, "invalid_scope", "That finding is not on this report.");
    findingId = rawFindingId;
    findingTitle = title;
  }
  const failingTestsRemain = report.outcomes.some((item) => item.status === "failed");
  const event: SignoffEvent = {
    id: ids.next("signoff"),
    reportId: report.id,
    applicationId: report.applicationId,
    grantId: grant.id,
    decision,
    comment,
    at: input.now,
    overridesFailingTest: false,
    signerLabel,
    ...(findingId ? { findingId, findingTitle } : {}),
  };
  const applicationName = current.applications.find((item) => item.id === report.applicationId)?.name ?? null;
  const next = appendActivity(
    { ...current, signoffEvents: [...current.signoffEvents, event] },
    ids,
    {
      applicationId: report.applicationId,
      applicationName,
      type: "signoff",
      summary: signoffActivitySummary({
        clientLabel: grant.clientLabel,
        decision,
        findingTitle,
        comment,
      }),
      detail: signoffActivityDetail(decision, failingTestsRemain, comment),
      occurredAt: input.now,
      fixture: false,
    },
  );
  return { state: next, event, failingTestsRemain };
}

export function deliverySnapshot(
  state: QaState,
  workspaceDisplayName?: string | null,
): {
  branding: { organizationName: string; footer: string | null; hasLogo: boolean } | null;
  workspaceDisplayName: string | null;
  scopes: Array<Omit<SecurityScope, "recentRunAt">>;
  personas: PersonaProfile[];
  grants: Array<Omit<ClientShareGrant, "tokenHash">>;
  signoffs: SignoffEvent[];
} {
  const current = ready(state);
  const branding = current.reportTemplates[0]
  ? {
        organizationName: current.reportTemplates[0].organizationName,
        footer: current.reportTemplates[0].footer,
        hasLogo: Boolean(current.reportTemplates[0].logoRef),
      }
    : null;
  const workspace =
    typeof workspaceDisplayName === "string" && workspaceDisplayName.trim()
      ? workspaceDisplayName.trim()
      : null;
  return {
    branding,
    workspaceDisplayName: workspace,
    scopes: current.securityScopes.map((scope) => ({
      id: scope.id,
      applicationId: scope.applicationId,
      approved: scope.approved,
      allowedChecks: scope.allowedChecks,
      productionApproved: scope.productionApproved,
      productionSafeChecks: scope.productionSafeChecks,
      throttlePerMinute: scope.throttlePerMinute,
      updatedAt: scope.updatedAt,
      environmentId: scope.environmentId ?? null,
      environmentKind: scope.environmentKind ?? "staging",
      consentVersion: scope.consentVersion ?? SECURITY_CONSENT_VERSION,
      approvedOrigins: scope.approvedOrigins ?? [],
      identityRefs: scope.identityRefs ?? [],
      expiresAt: scope.expiresAt ?? null,
      revokedAt: scope.revokedAt ?? null,
    })),
    personas: current.personaProfiles,
    grants: current.clientShareGrants.map((grant) => ({
      id: grant.id,
      reportId: grant.reportId,
      applicationId: grant.applicationId,
      clientLabel: grant.clientLabel,
      role: grant.role,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      createdAt: grant.createdAt,
    })),
    signoffs: current.signoffEvents,
  };
}

export function requirementCoverage(state: QaState, applicationId: string): {
  requirements: number;
  confirmed: number;
  verified: number;
  untested: number;
  needsClarification: number;
} {
  const current = ready(state);
  const items = current.requirements.filter((requirement) => requirement.applicationId === applicationId && requirement.state !== "retired");
  const confirmed = items.filter((requirement) => requirement.state === "approved" && !requirement.needsClarification && !requirement.unsupported);
  const verified = confirmed.filter((requirement) =>
    current.requirementTestLinks.some((link) => link.requirementId === requirement.id && link.status === "verified"),
  );
  const untested = confirmed.filter(
    (requirement) =>
      !current.requirementTestLinks.some(
        (link) => link.requirementId === requirement.id && (link.status === "verified" || link.status === "failed"),
      ),
  );
  return {
    requirements: items.length,
    confirmed: confirmed.length,
    verified: verified.length,
    untested: untested.length,
    needsClarification: items.filter((requirement) => requirement.needsClarification).length,
  };
}
