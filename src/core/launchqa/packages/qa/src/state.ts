import type { Dsl, Locator } from "../../contracts/src/index";
import type { UxRecommendation } from "./ux-recommendation";

export type Severity = "critical" | "high" | "medium" | "low";

export type Outcome =
  | "pass"
  | "fail"
  | "blocked"
  | "inconclusive"
  | "skipped"
  | "cancelled";

export type FailureCategory =
  | "product_mismatch"
  | "network"
  | "auth_fixture"
  | "selector_drift"
  | "runner"
  | "uncertain_expected"
  | "policy_denial";

export type FactProvenance =
  | "observed"
  | "user_approved"
  | "user_proposed"
  | "repository_doc"
  | "model_inference"
  | "confirmed_defect";

export type ConfidenceClass = "observed" | "inferred" | "approved" | "contradicted" | "uncertain";

export type KnowledgeFact = {
  id: string;
  applicationId: string;
  organizationId?: string | null;
  environmentId: string | null;
  deploymentId: string | null;
  type: string;
  key: string;
  value: string;
  provenance: FactProvenance;
  confidence: "observed" | "inferred" | "approved" | "uncertain";
  confidenceClass?: ConfidenceClass;
  environmentApplicability?: string[];
  sourceRevision?: string | null;
  lastVerifiedAt?: string | null;
  invalidationReason?: string | null;
  verificationState: "unverified" | "verified" | "contradicted" | "stale";
  version: number;
  evidenceIds: string[];
  createdAt: string;
  fixture: boolean;
};

export type KnowledgeQuestion = {
  id: string;
  applicationId: string;
  prompt: string;
  factIds: string[];
  createdAt: string;
  fixture: boolean;
};

export type Requirement = {
  id: string;
  applicationId: string;
  organizationId?: string | null;
  description: string;
  acceptance: string;
  state: "proposed" | "approved" | "retired";
  fixture: boolean;
  provenance?: FactProvenance;
  environmentApplicability?: string[];
  confidenceClass?: ConfidenceClass;
  sourceRevision?: string | null;
  lastVerifiedAt?: string | null;
  invalidationReason?: string | null;
  version?: number;
  createdAt?: string;
  sourceRef?: string | null;
  importId?: string | null;
  confirmedAt?: string | null;
  needsClarification?: boolean;
  unsupported?: boolean;
  clientApproved?: boolean;
};

export type KnowledgeEdge = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  relation: "depends_on" | "implements" | "covers" | "observed_on" | "role_of" | "affects" | "contradicts";
  createdAt: string;
};

export type RepositoryFileRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  path: string;
  blobHash: string;
  commit: string;
  summary: string;
  sensitivity: "public" | "internal" | "secret" | "binary" | "generated" | "denied";
  indexedAt: string;
};

/** Read-only check of business state. Page text stays on the execution evidence, not here. */
export type ScenarioAssertion =
  | { id: string; op: "assertVisible"; locator: Locator }
  | { id: string; op: "assertText"; locator: Locator; text: string }
  | { id: string; op: "assertUrl"; path: string };

export type ScenarioSetupTier = "approved_account" | "browser_recipe" | "unsupported";

export type ScenarioRiskClass = "read_only" | "approved_staging_mutation" | "unsupported";

export type ScenarioSource = "user_approved" | "observed" | "imported" | "inferred";

/**
 * Immutable scenario version stored with workflows in the per-org JSON state.
 * Prepared resource ids live on the SQLite run, not on this record.
 */
export type ScenarioVersionRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  workflowId: string;
  workflowKey: string;
  requirementId: string;
  environmentId: string;
  scenarioKey: string;
  version: number;
  stateLabel: string;
  setupTier: ScenarioSetupTier;
  preconditions: ScenarioAssertion[];
  preparationRecipe: Dsl | null;
  verificationAssertions: ScenarioAssertion[];
  cleanupRecipe: Dsl | null;
  identityRefs: string[];
  allowedResourceTypes: string[];
  requiredPermissions: string[];
  riskClass: ScenarioRiskClass;
  source: ScenarioSource;
  approvalStatus: "proposed" | "approved";
  applicability: string[];
  lastValidatedBuild: string | null;
  expiresAt: string | null;
  estimatedCost: { setupMs: number | null };
  blockedReason: string | null;
  setupRequest: string | null;
  ownedResourceTemplates: Array<{ type: string; ref: string }>;
  createdAt: string;
};

export type WorkflowRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  key: string;
  name: string;
  critical: boolean;
  role: string | null;
  pathHints: string[];
  provenance: FactProvenance;
  environmentApplicability: string[];
  confidenceClass: ConfidenceClass;
  sourceRevision: string | null;
  lastVerifiedAt: string | null;
  invalidationReason: string | null;
  version: number;
  createdAt: string;
  /** User decision for this journey. Criticality lives on `critical`; the oracle does not. */
  decision?: "confirmed" | "edited" | "deferred" | "skipped";
  expectedOutcomeRef?: string | null;
  approvalProvenance?: "user_confirmed" | "user_edited" | "user_deferred" | "user_skipped";
  accountLabel?: string | null;
};

export type TestVersionRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  workflowId: string;
  name: string;
  expectedBehavior: string;
  locator: string | null;
  phase: "deterministic_regression" | "targeted_exploration" | "broader_smoke";
  provenance: FactProvenance;
  environmentApplicability: string[];
  confidenceClass: ConfidenceClass;
  sourceRevision: string | null;
  lastVerifiedAt: string | null;
  invalidationReason: string | null;
  version: number;
  supersededBy: string | null;
  createdAt: string;
};

export type DeploymentRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  environmentId: string;
  sha: string;
  successful: boolean;
  priorSha: string | null;
  createdAt: string;
  provenance: FactProvenance;
  environmentApplicability: string[];
  confidenceClass: ConfidenceClass;
  sourceRevision: string | null;
  lastVerifiedAt: string | null;
  invalidationReason: string | null;
};

export type ChangeAssessmentRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  environmentId: string;
  deploymentId: string;
  deployedSha: string;
  priorSha: string | null;
  status: "queued" | "assessed" | "blocked";
  changedFiles: string[];
  affectedWorkflowIds: string[];
  prioritizedTestIds: string[];
  runPhases: Array<{ phase: TestVersionRecord["phase"]; testIds: string[] }>;
  rationale: string;
  uncertainty: "low" | "medium" | "high";
  exhaustive: false;
  commitEqualsDeployment: false;
  sourceAccess: "available" | "missing" | "provided";
  routeReason: string | null;
  metrics: {
    precision: number | null;
    recall: number | null;
    costUsd: number;
    latencyMs: number;
    reproducible: boolean;
  };
  createdAt: string;
};

export type CoverageRecord = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  subjectType: "requirement" | "workflow";
  subjectId: string;
  environmentId: string;
  build: string | null;
  status: "verified" | "unverified" | "failed" | "stale" | "not_run";
  evidenceIds: string[];
  createdAt: string;
};

export type ModelDisclosure = {
  id: string;
  applicationId: string;
  organizationId: string | null;
  fileIds: string[];
  snippets: string[];
  purpose: string;
  createdAt: string;
  deletedAt: string | null;
};

export type OutboxEvent = {
  id: string;
  eventType: "knowledge.updated" | "coverage.changed" | "change.assessed";
  target: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  status: "pending";
  createdAt: string;
};

export type EvidenceRef = {
  id: string;
  title: string;
  detail: string;
  kind: "screenshot" | "trace" | "console" | "network" | "note";
  fixture: boolean;
  /** PNG bytes for a verification screenshot. Omitted from inbox lists. */
  imageBase64?: string | null;
};

export type ReproductionAssertion = {
  op: "assertText" | "assertVisible" | "assertUrl" | "statement";
  detail: string;
};

export type ScanContrastVerification = {
  kind: "contrast";
  pageUrl: string;
  selector: string;
  viewport: { width: number; height: number; label: string | null };
  minimumRatio: number;
  foreground: string | null;
  background: string | null;
  accessibleName: string | null;
  role: string | null;
  measuredRatio: number | null;
};

/** The exact check a finding was confirmed from. `dsl` is null when it cannot be replayed. */
export type FindingReproduction = {
  url: string;
  viewport: { width: number; height: number; label: string | null } | null;
  role: string | null;
  dsl: Dsl | null;
  assertions: ReproductionAssertion[];
  /** Replayable public-scan check (contrast, etc.) for verify-fix and re-check. */
  scanVerification?: ScanContrastVerification | null;
};

export type AgentHandoff = {
  agent: "cursor" | "claude_code";
  label: "Cursor" | "Claude Code";
  state: "sent" | "queued" | "opened";
  at: string;
  detail: string;
  externalUrl: string | null;
};

/** User approval for a coding agent to apply a fix. Copying the prompt does not set this. */
export type FixAgentApproval = {
  state: "approved" | "not_approved";
  approvedAt: string | null;
  approvedBy: string | null;
};

export type FindingStatus =
  | "candidate"
  | "investigating"
  | "confirmed"
  | "inconclusive"
  | "dismissed"
  | "reported"
  | "retest_pending"
  | "resolved"
  | "reopened";

export type JourneyCheckStatus =
  | "passed"
  | "confirmed_failure"
  | "inconclusive"
  | "blocked"
  | "skipped"
  | "not_attempted"
  | "cancelled"
  | "superseded";

export type JourneyReadiness = "attention_required" | "checked_scope_passed" | "incomplete" | "not_assessed";

export type JourneyCheck = {
  id: string;
  title: string;
  outcome: JourneyCheckStatus;
  reason: string;
  nextStep: string | null;
  origin: "planned" | "discovered";
  role: string | null;
  viewportLabel: string | null;
  scenarioVersion: string | null;
  evidenceIds: string[];
};

export type JourneyReport = {
  id: string;
  applicationId: string;
  version: number;
  createdAt: string;
  environmentLabel: string;
  build: string;
  browser: string;
  narrative: string;
  readiness: JourneyReadiness;
  checks: JourneyCheck[];
  limitations: string[];
};

export type JourneyContext = {
  role: string;
  scenario: string;
  viewportLabel: string | null;
  comparableVerdict: string;
  executionIds: string[];
};

export type HighlightBox = { x: number; y: number; width: number; height: number };

/** Metadata for findings created from a paired device's local Playwright check. */
export type LocalDeviceFindingSource = {
  deviceId: string;
  runId: string;
  problemId: string;
  pageUrl: string;
  origin: string;
  kind: PublicScanProblemRecord["kind"];
  ruleId: string;
  element: string | null;
  viewport: string | null;
  baselineScreenshot: string | null;
  recheckScreenshot: string | null;
  highlightBox?: HighlightBox | null;
};

/** Metadata for findings created from Stage A background watch passes on a verified app. */
export type WatchBackgroundFindingSource = {
  scanId: string;
  problemId: string;
  pageUrl: string;
  environmentId: string;
  kind: string;
  ruleId: string;
  element: string | null;
  viewport: string | null;
  routePattern: string;
};

/** Metadata for findings created from read-only public site scans. */
export type PublicScanFindingSource = {
  scanId: string;
  problemId: string;
  pageUrl: string;
  origin: string;
  kind: PublicScanProblemRecord["kind"];
  ruleId: string;
  element: string | null;
  viewport: string | null;
  /** Screenshot from the scan that first created or last updated this finding. */
  baselineScreenshot: string | null;
  /** Screenshot from the most recent successful re-check capture. */
  recheckScreenshot: string | null;
  highlightBox?: HighlightBox | null;
  elementAccessibleName?: string | null;
  elementRole?: string | null;
  contrastForeground?: string | null;
  contrastBackground?: string | null;
  contrastMeasuredRatio?: number | null;
  contrastMinimumRatio?: number | null;
  /** Added while its scan is still running; the finished scan keeps or removes it. */
  provisional?: boolean;
};

export type FindingRecord = {
  id: string;
  applicationId: string;
  applicationName: string;
  environmentId: string;
  fingerprint: string;
  title: string;
  summary: string;
  whyItMatters: string;
  nextStep: string;
  severity: Severity;
  severitySource: "approved_rule" | "unclassified";
  status: FindingStatus;
  verification:
    | "needs_review"
    | "confirmed"
    | "intermittent"
    | "evidence_incomplete"
    | "not_a_defect";
  reproducedCount: number;
  reproductionRate: { failed: number; observed: number } | null;
  reportedTo: string | null;
  expected: string;
  actual: string;
  impact: string;
  reproSteps: string[];
  hypothesis: string | null;
  sourceFiles?: Array<{ path: string; rationale: string }>;
  deployment: string | null;
  commit: string | null;
  oracleId: string | null;
  workflowKey: string;
  assertionSignature: string;
  evidence: EvidenceRef[];
  fixture: boolean;
  createdAt: string;
  updatedAt: string;
  history: Array<{ at: string; label: string; actor: string }>;
  category?: VisualCategory | null;
  objectivity?: VisualObjectivity | null;
  sourceRule?: string | null;
  region?: VisualRegion | null;
  proposalStatus?: ProposalStatus | null;
  snoozedUntil?: string | null;
  visualReviewId?: string | null;
  visualCaptureId?: string | null;
  visualStateKey?: string | null;
  visualViewport?: string | null;
  viewportWidth?: number | null;
  viewportHeight?: number | null;
  uxRecommendation?: UxRecommendation | null;
  strategyCategory?: StrategyId | null;
  findingCategory?: FindingCategory | null;
  classification?: "confirmed_defect" | "risk" | "inconclusive" | null;
  limitations?: string | null;
  journey?: JourneyContext | null;
  securityKind?: SecurityKind | null;
  redactionStatus?: "redacted" | "none" | null;
  scopeVersion?: string | null;
  expectationProvenance?: string | null;
  reproductionStatus?: "reproduced" | "single_observation" | "needs_human_review" | "blocked" | null;
  /** Stored check this finding came from. Absent on findings recorded before replay was stored. */
  reproduction?: FindingReproduction | null;
  /** Last handoff to a connected coding agent. */
  agentHandoff?: AgentHandoff | null;
  /** Whether the user approved a coding agent to edit source for this finding. */
  fixAgentApproval?: FixAgentApproval | null;
  /** First MCP fetch of an approved fix package for this finding. */
  fixAgentPickup?: import("./fix-agent-events").FixAgentPickup | null;
  /** Latest agent-reported fix (does not resolve the finding). */
  fixAgentReport?: import("./fix-agent-events").FixAgentReport | null;
  /** Short webm from the confirming run. Persisted as lqrec:<uuid>. */
  recordingRef?: string | null;
  /** Present when `workflowKey` is `public-site-scan`. */
  publicScanSource?: PublicScanFindingSource | null;
  /** Present when `workflowKey` is `local-device-scan`. */
  localDeviceSource?: LocalDeviceFindingSource | null;
  /** Present when `workflowKey` is `watch.background`. */
  watchBackgroundSource?: WatchBackgroundFindingSource | null;
};

export type ActivityEvent = {
  id: string;
  applicationId: string | null;
  applicationName: string | null;
  type: string;
  summary: string;
  detail: string;
  occurredAt: string;
  fixture: boolean;
  /** Visual-review events that share a group are one Activity outcome. */
  groupId?: string | null;
};

export type VisualCategory = "visual_defect" | "accessibility" | "ux_suggestion" | "needs_clarification";

export type VisualObjectivity = "objective" | "subjective";

export type ProposalStatus =
  | "none"
  | "proposed"
  | "approved"
  | "rejected"
  | "handed_off"
  | "verified"
  | "partial"
  | "unverified"
  | "snoozed"
  | "dismissed";

export type VisualRegion = {
  selector: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Conversation = {
  id: string;
  applicationId: string | null;
  findingId: string | null;
  createdAt: string;
};

export type ConversationMessage = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  status: "answered" | "needs_input" | "blocked" | "not_configured";
  evidenceRefs: string[];
  idempotencyKey: string | null;
  createdAt: string;
};

export type AssistantTestFollowup = {
  id: string;
  organizationId: string;
  conversationId: string;
  userMessageId: string;
  resultMessageId: string | null;
  scanId: string;
  goal: string;
  status: "running" | "completed" | "failed";
  createdAt: string;
  completedAt: string | null;
};

export type StoredPolicy = {
  environmentId: string;
  version: number;
  revokedAt: string | null;
  paused: boolean;
  readOnly: boolean;
  allowedPathPrefixes: string[];
  deniedPathPrefixes: string[];
  allowedOps: string[];
  allowedIdentityRefs: string[];
  maxActions: number;
};

export type StoredApplication = {
  id: string;
  name: string;
  environmentLabel: string;
  connectionStatus: "connected" | "degraded" | "disconnected";
  fixture: boolean;
};

export type StoredPlan = {
  id: string;
  applicationId: string;
  environmentId: string;
  goal: string;
  status: "ready" | "needs_input" | "not_configured" | "blocked";
  summary: string;
  createdAt: string;
  tests: unknown[];
  deploymentId?: string | null;
  factIds?: string[];
};

export type VisualBox = {
  id: string;
  selector: string;
  role: string | null;
  name: string | null;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scrollWidth?: number;
  scrollHeight?: number;
  clipped?: boolean;
  color?: string | null;
  background?: string | null;
  fontSize?: number | null;
  focusable?: boolean;
  focusVisible?: boolean | null;
  interactive?: boolean;
  required?: boolean;
  overflowX?: string | null;
  overflowY?: string | null;
  textOverflow?: string | null;
  whiteSpace?: string | null;
  opacity?: number | null;
  pointerEvents?: string | null;
  disabled?: boolean;
  ariaDisabled?: boolean;
  ariaHidden?: boolean;
  position?: string | null;
  clip?: string | null;
  lineClamp?: number | null;
  transform?: string | null;
  foregroundMeasurable?: boolean;
  backgroundMeasurable?: boolean;
  visibleAtCenter?: boolean;
  inConsentBanner?: boolean;
};

export type VisualMask = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  reason: string;
};

export type VisualViewport = {
  width: number;
  height: number;
  label: string;
};

export type LayoutChange = {
  selector: string;
  property: string;
  value: string;
};

export type PageLayoutMetricsRecord = {
  documentScrollWidth: number;
  documentClientWidth: number;
  viewportInnerWidth: number;
};

export type VisualCapture = {
  url: string;
  title: string;
  viewport: VisualViewport;
  deviceScale: number;
  browser: string;
  build: string;
  stateKey: string;
  environmentId?: string | null;
  screenshotBase64?: string | null;
  masks: VisualMask[];
  boxes: VisualBox[];
  layoutMetrics?: PageLayoutMetricsRecord | null;
  intentionalChange?: { kind: "theme"; note: string } | null;
  formValues?: Record<string, string>;
  authorized: boolean;
  fixture?: boolean;
};

export type StoredVisualCapture = {
  id: string;
  applicationId: string;
  build: string;
  stateKey: string;
  viewportLabel: string;
  artifactId: string | null;
  createdAt: string;
  capture: VisualCapture;
};

export type VisualArtifact = {
  id: string;
  applicationId: string;
  kind: "screenshot" | "preview";
  mediaType: string;
  bytesBase64: string | null;
  deletedAt: string | null;
  createdAt: string;
};

export type BaselineBox = {
  selector: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string | null;
  background: string | null;
  text: string;
  masked: boolean;
};

export type VisualBaseline = {
  id: string;
  applicationId: string;
  environmentId: string;
  build: string;
  stateKey: string;
  viewportLabel: string;
  artifactId: string | null;
  version: number;
  boxes: BaselineBox[];
  createdAt: string;
};

export type VisualComparison = {
  id: string;
  reviewId: string;
  baselineId: string | null;
  applicationId: string;
  stateKey: string;
  viewportLabel: string;
  diffSummary: string;
  threshold: number;
  maskIds: string[];
  result: "match" | "intentional" | "needs_clarification" | "masked_stable" | "no_baseline";
  createdAt: string;
};

export type UxProposal = {
  id: string;
  findingId: string;
  reviewId: string;
  version: number;
  rationale: string;
  changeSpec: LayoutChange[];
  constraints: string[];
  acceptance: string[];
  approval: "pending" | "approved" | "rejected" | "snoozed";
  snoozedUntil: string | null;
  illustrative: boolean;
  executable: boolean;
  createdAt: string;
};

export type RepairPreview = {
  id: string;
  proposalId: string;
  findingId: string;
  method: "sandbox_html" | "live_screenshot";
  html: string | null;
  costCents: number;
  status: "ready" | "unavailable" | "budget_exhausted";
  reason: string | null;
  sourceScreenshotId: string | null;
  afterScreenshotId: string | null;
  viewport: VisualViewport;
  strippedUnsafe: boolean;
  illustrative: boolean;
  /** Fingerprint of layout changes used for this preview (cache key). */
  changeFingerprint?: string;
  createdAt: string;
};

export type UxVerification = {
  id: string;
  proposalId: string | null;
  findingId: string;
  reviewId: string | null;
  build: string;
  outcome: "verified" | "partial" | "unverified" | "failed";
  evidence: string;
  functionalPass: boolean;
  layoutPass: boolean;
  createdAt: string;
};

export type ImageConceptStatus = {
  status: "not_requested" | "skipped";
  reason: string | null;
  label: string | null;
};

export type VisualReviewJob = {
  id: string;
  applicationId: string;
  status: "completed" | "failed";
  message: string;
  findingIds: string[];
  comparisonIds: string[];
  proposalIds: string[];
  previewCostCents: number;
  usefulSuggestionRate: number | null;
  falsePositiveRate: number | null;
  imageConcept: ImageConceptStatus;
  createdAt: string;
};

export type VisualPolicy = {
  proactiveReview: boolean;
  previewBudgetCents: number;
  spentCents: number;
  imageGeneration: "off" | "on";
};

export type StrategyId =
  | "functional"
  | "exploratory"
  | "visual"
  | "accessibility"
  | "business_logic"
  | "role_access"
  | "security"
  | "persona"
  | "regression";

export type FindingCategory = "functional" | "ux" | "security";

export type SecurityKind =
  | "confirmed_violation"
  | "configuration_observation"
  | "blocked_or_unverified";

export type SyntheticTenantRole = "admin" | "member" | "guest";

export type SecurityAuditDecision = {
  id: string;
  correlationId: string;
  applicationId: string;
  action: string;
  check: string | null;
  allowed: boolean;
  reason: string;
  at: string;
};

export type StrategyMeasurement = {
  strategy: StrategyId;
  confirmedDefects: number;
  risks: number;
  passes: number;
  inconclusive: number;
  blocked: number;
  linkedRequirements: number;
  verifiedRequirements: number;
  actionsUsed: number;
  budgetActions: number;
  precision: number | null;
  coverage: number | null;
  recordedAt: string;
};

export type StrategyConfig = {
  id: string;
  applicationId: string;
  strategy: StrategyId;
  enabled: boolean;
  budget: { maxActions: number; maxDurationMs: number };
  lastMeasurement: StrategyMeasurement | null;
};

export type PersonaKey = "first_time_user" | "returning_user" | "admin" | "mobile_user";

export type PersonaProfile = {
  id: string;
  applicationId: string;
  key: PersonaKey;
  label: string;
  behavioralGoal: string;
  approved: boolean;
  synthetic: true;
  viewport: { width: number; height: number } | null;
};

export type RequirementImport = {
  id: string;
  applicationId: string;
  sourceName: string;
  excerpt: string;
  version: number;
  createdAt: string;
};

export type RequirementTestLink = {
  id: string;
  applicationId: string;
  requirementId: string;
  strategy: StrategyId;
  status: "unverified" | "verified" | "failed" | "unsupported";
  build: string | null;
  updatedAt: string;
};

export type SecurityCheck =
  | "headers"
  | "session"
  | "role_restriction"
  | "account_isolation"
  | "auth_session";

export type SecurityScope = {
  id: string;
  applicationId: string;
  approved: boolean;
  allowedChecks: SecurityCheck[];
  productionApproved: boolean;
  productionSafeChecks: Array<"headers">;
  throttlePerMinute: number;
  recentRunAt: string[];
  updatedAt: string;
  environmentId?: string | null;
  environmentKind?: "staging" | "production";
  consentVersion?: string;
  approvedOrigins?: string[];
  identityRefs?: string[];
  approvingUserId?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revocationHistory?: Array<{ at: string; reason: string }>;
  verifiedStagingRequired?: boolean;
  constraints?: {
    maxActions: number;
    maxDurationMs: number;
    destructive: false;
  };
};

export type ReportTemplate = {
  id: string;
  organizationName: string;
  footer: string | null;
  logoRef?: string | null;
  updatedAt: string;
};

export type ReportOutcomeStatus = "verified" | "failed" | "untested" | "unknown";

export type ReportOutcome = {
  requirementId: string;
  title: string;
  status: ReportOutcomeStatus;
  detail: string;
};

export type ReportSnapshot = {
  id: string;
  applicationId: string;
  version: number;
  createdAt: string;
  environmentLabel: string;
  build: string;
  brandingName: string;
  brandingLogoRef?: string | null;
  outcomes: ReportOutcome[];
  openIssues: string[];
  unknowns: string[];
  limitations: string[];
  rendered: string;
  reportKind?: "requirements" | "scan";
  scanSourceId?: string;
  scan?: import("./scan-report").ScanReportBody;
  /** Finding ids whose recordings are copied into this client report. */
  openFindingClips?: Array<{ findingId: string; title: string }>;
};

export type ClientShareGrant = {
  id: string;
  reportId: string;
  applicationId: string;
  clientLabel: string;
  role: "client";
  tokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
};

export type SignoffDecision = "approve" | "reject" | "comment";

export type SignoffEvent = {
  id: string;
  reportId: string;
  applicationId: string;
  grantId: string;
  decision: SignoffDecision;
  comment: string;
  at: string;
  overridesFailingTest: false;
  /** Optional name or label the client gives when signing off. */
  signerLabel?: string | null;
  /** When the client responds on one finding in a scan report. */
  findingId?: string | null;
  /** Snapshot of the finding title for activity and owner views. */
  findingTitle?: string | null;
};

/** One problem from a read-only public scan. `screenshot` is a JPEG data URL, or null. */
export type PublicScanProblemRecord = {
  id: string;
  kind: "layout" | "contrast" | "console" | "request" | "link" | "secret" | "launch" | "journey";
  description: string;
  severity: Severity;
  viewport: string | null;
  screenshot: string | null;
  fingerprint: string;
  ruleId: string;
  element: string | null;
  highlightBox?: HighlightBox | null;
  elementAccessibleName?: string | null;
  elementRole?: string | null;
  contrastForeground?: string | null;
  contrastBackground?: string | null;
  contrastMeasuredRatio?: number | null;
  contrastMinimumRatio?: number | null;
  plainTitle?: string;
  plainWhere?: string;
  plainMeasured?: string | null;
  plainExplanation?: string;
  plainFix?: string;
  occurrenceSummary?: string | null;
  recording?: string | null;
  /** False until the second pass has seen it again. Absent on problems that are never second-checked. */
  rechecked?: boolean;
};

export type PublicScanPageRecord = {
  url: string;
  title: string;
  problems: PublicScanProblemRecord[];
};

/**
 * One read-only public scan for an organization.
 * `permissionConfirmed` is stored only after the signed-in user confirms it.
 * A `running` row newer than 15 minutes is the in-flight lock for `userId`.
 */
export type PublicScanRunRecord = {
  id: string;
  organizationId: string;
  userId: string;
  url: string;
  origin: string;
  /** Hostname with a trailing dot and a leading www. removed. */
  domain: string;
  permissionConfirmed: true;
  permissionConfirmedAt: string;
  status: "running" | "completed" | "failed";
  createdAt: string;
  finishedAt: string | null;
  scopeLine: string;
  pagesChecked: number;
  /** Pages queued for capture when the scan started; may exceed pagesChecked on partial runs. */
  pagesPlanned?: number;
  pages: PublicScanPageRecord[];
  empty: boolean;
  connectHref: "/applications?connect=1";
  note: string | null;
  checkEngineVersion?: string | null;
  /** Same-origin candidate pages not scanned because of the page limit. */
  overLimitPageCount: number;
  /** Full URLs skipped because robots.txt disallows them (not just a count in `note`). */
  robotsSkippedUrls: string[];
  /** Assets skipped during exposed-secret scanning (budget, size, robots). */
  secretScanSkipped?: Array<{ url: string; reason: string }>;
  launchBasics?: {
    siteProblems: PublicScanProblemRecord[];
    notChecked: string[];
  };
  errorCode: string | null;
  errorMessage: string | null;
  /** In-flight scan progress for polling UI (not mirrored to public_scan_runs SQL columns). */
  progress?: {
    phase: "queued" | "exploring" | "journeys" | "capturing" | "confirming" | "building_report";
    page?: number;
    total?: number;
    label?: string;
  };
  /** Autonomous browser exploration summary for the scan UI. */
  explorationCoverage?: import("./public-scan-exploration-coverage").PublicScanExplorationCoverage | null;
  /** Route patterns that received a confirm recheck during this scan (used for regression "fixed" counts). */
  confirmRecheckedRoutePatterns?: string[];
  loggedInAppCoverage?: {
    appPagesFound: number;
    appPagesChecked: number;
    unchecked: Array<{ url: string; reason: "page_limit" | "time_limit" | "capture_failed" }>;
  } | null;
  /** Workspace app id when scan origin matches a saved environment URL (not stored on SQL rows). */
  linkedApplicationId?: string | null;
  /** Set when a verified test-account session will run this scan (longer stale thresholds). */
  loggedInScanEligible?: boolean;
};

/**
 * One consumed public-scan allowance.
 * Count rows in the rolling hour for the user and for the domain.
 * Do not store a counter. The repository that holds these rows enforces the cap.
 */
export type PublicScanAllowanceRecord = {
  id: string;
  organizationId: string;
  userId: string;
  domain: string;
  createdAt: string;
};

export type QaState = {
  applications: StoredApplication[];
  facts: KnowledgeFact[];
  questions: KnowledgeQuestion[];
  requirements: Requirement[];
  policies: StoredPolicy[];
  findings: FindingRecord[];
  activity: ActivityEvent[];
  conversations: Conversation[];
  messages: ConversationMessage[];
  plans: StoredPlan[];
  visualCaptures: StoredVisualCapture[];
  visualArtifacts: VisualArtifact[];
  visualBaselines: VisualBaseline[];
  visualComparisons: VisualComparison[];
  uxProposals: UxProposal[];
  repairPreviews: RepairPreview[];
  uxVerifications: UxVerification[];
  visualReviews: VisualReviewJob[];
  visualPolicy: VisualPolicy;
  edges: KnowledgeEdge[];
  repositoryFiles: RepositoryFileRecord[];
  workflows: WorkflowRecord[];
  scenarios: ScenarioVersionRecord[];
  testVersions: TestVersionRecord[];
  deployments: DeploymentRecord[];
  changeAssessments: ChangeAssessmentRecord[];
  coverageRecords: CoverageRecord[];
  modelDisclosures: ModelDisclosure[];
  outbox: OutboxEvent[];
  strategyConfigs: StrategyConfig[];
  personaProfiles: PersonaProfile[];
  requirementImports: RequirementImport[];
  requirementTestLinks: RequirementTestLink[];
  securityScopes: SecurityScope[];
  securityAuditLog: SecurityAuditDecision[];
  reportTemplates: ReportTemplate[];
  reportSnapshots: ReportSnapshot[];
  journeyReports: JourneyReport[];
  clientShareGrants: ClientShareGrant[];
  signoffEvents: SignoffEvent[];
  publicScanRuns: PublicScanRunRecord[];
  publicScanAllowances: PublicScanAllowanceRecord[];
  assistantTestFollowups?: AssistantTestFollowup[];
  reportScreenshotUploads?: import("./scan-report").ScanReportScreenshotBytes[];
  publicScanScreenshotUploads?: import("./scan-screenshot-media").PublicScanScreenshotUpload[];
  reportBrandingLogoUploads?: import("./report-branding-logo").ReportBrandingLogoBytes[];
  findingRecordingUploads?: import("./finding-recordings").FindingRecordingBytes[];
  clientReportRecordingUploads?: import("./finding-recordings").ClientReportRecordingBytes[];
};

export function emptyState(): QaState {
  return {
    applications: [],
    facts: [],
    questions: [],
    requirements: [],
    policies: [],
    findings: [],
    activity: [],
    conversations: [],
    messages: [],
    plans: [],
    visualCaptures: [],
    visualArtifacts: [],
    visualBaselines: [],
    visualComparisons: [],
    uxProposals: [],
    repairPreviews: [],
    uxVerifications: [],
    visualReviews: [],
    visualPolicy: {
      proactiveReview: true,
      previewBudgetCents: 100,
      spentCents: 0,
      imageGeneration: "off",
    },
    edges: [],
    repositoryFiles: [],
    workflows: [],
    scenarios: [],
    testVersions: [],
    deployments: [],
    changeAssessments: [],
    coverageRecords: [],
    modelDisclosures: [],
    outbox: [],
    strategyConfigs: [],
    personaProfiles: [],
    requirementImports: [],
    requirementTestLinks: [],
    securityScopes: [],
    securityAuditLog: [],
    reportTemplates: [],
    reportSnapshots: [],
    journeyReports: [],
    clientShareGrants: [],
    signoffEvents: [],
    publicScanRuns: [],
    publicScanAllowances: [],
    assistantTestFollowups: [],
  };
}

export function hydrateState(raw: Partial<QaState> | null | undefined): QaState {
  const base = emptyState();
  if (!raw || !Array.isArray(raw.findings)) return base;
  return {
    ...base,
    ...raw,
    applications: raw.applications ?? [],
    facts: raw.facts ?? [],
    questions: raw.questions ?? [],
    requirements: raw.requirements ?? [],
    policies: raw.policies ?? [],
    findings: raw.findings,
    activity: raw.activity ?? [],
    conversations: raw.conversations ?? [],
    messages: raw.messages ?? [],
    plans: raw.plans ?? [],
    visualCaptures: raw.visualCaptures ?? [],
    visualArtifacts: raw.visualArtifacts ?? [],
    visualBaselines: raw.visualBaselines ?? [],
    visualComparisons: raw.visualComparisons ?? [],
    uxProposals: raw.uxProposals ?? [],
    repairPreviews: raw.repairPreviews ?? [],
    uxVerifications: raw.uxVerifications ?? [],
    visualReviews: raw.visualReviews ?? [],
    visualPolicy: { ...base.visualPolicy, ...(raw.visualPolicy ?? {}) },
    edges: raw.edges ?? [],
    repositoryFiles: raw.repositoryFiles ?? [],
    workflows: raw.workflows ?? [],
    scenarios: raw.scenarios ?? [],
    testVersions: raw.testVersions ?? [],
    deployments: raw.deployments ?? [],
    changeAssessments: raw.changeAssessments ?? [],
    coverageRecords: raw.coverageRecords ?? [],
    modelDisclosures: raw.modelDisclosures ?? [],
    outbox: raw.outbox ?? [],
    strategyConfigs: raw.strategyConfigs ?? [],
    personaProfiles: raw.personaProfiles ?? [],
    requirementImports: raw.requirementImports ?? [],
    requirementTestLinks: raw.requirementTestLinks ?? [],
    securityScopes: raw.securityScopes ?? [],
    securityAuditLog: raw.securityAuditLog ?? [],
    reportTemplates: raw.reportTemplates ?? [],
    reportSnapshots: raw.reportSnapshots ?? [],
    journeyReports: raw.journeyReports ?? [],
    clientShareGrants: raw.clientShareGrants ?? [],
    signoffEvents: raw.signoffEvents ?? [],
    publicScanRuns: (raw.publicScanRuns ?? []).map((run) => {
      const record = run as PublicScanRunRecord;
      return {
        ...record,
        overLimitPageCount: record.overLimitPageCount ?? 0,
        robotsSkippedUrls: record.robotsSkippedUrls ?? [],
        secretScanSkipped: record.secretScanSkipped ?? [],
        pages: record.pages.map((page) => ({
          ...page,
          problems: page.problems.map((problem) => ({
            ...problem,
            fingerprint: problem.fingerprint ?? "",
            ruleId: problem.ruleId ?? problem.kind,
            element: problem.element ?? null,
          })),
        })),
      };
    }),
    publicScanAllowances: raw.publicScanAllowances ?? [],
    assistantTestFollowups: raw.assistantTestFollowups ?? [],
  };
}

export function normalizeState(input: unknown): QaState {
  if (!input || typeof input !== "object") return emptyState();
  return hydrateState(input as Partial<QaState>);
}
