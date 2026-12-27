/** One browser interaction proposed by an exploration planner (human or AI). */
export type ExplorationAction =
  | { kind: "navigate"; url: string }
  | { kind: "click"; target: ExplorationActionTarget }
  | { kind: "hover"; target: ExplorationActionTarget }
  | { kind: "scroll"; direction: "down" | "up" | "top" | "bottom"; amountPx?: number }
  | { kind: "type"; target: ExplorationActionTarget; text: string }
  | { kind: "submit"; target: ExplorationActionTarget }
  | { kind: "open_menu"; target: ExplorationActionTarget }
  | { kind: "switch_tab"; target: ExplorationActionTarget }
  | { kind: "back" };

/** Metadata used by the safety guard (text, ARIA, roles, href, form). */
export type ExplorationActionTarget = {
  href?: string | null;
  role?: string | null;
  name?: string | null;
  ariaLabel?: string | null;
  text?: string | null;
  selector?: string | null;
  formAction?: string | null;
  formMethod?: string | null;
};

export type ExplorationInteractable = ExplorationActionTarget & {
  kind: "link" | "button" | "submit" | "textbox" | "other";
};

export type ExplorationFailedRequest = {
  url: string;
  status: number | null;
  error: string | null;
};

/** Evidence captured after each harness step. */
export type ExplorationStepCapture = {
  stepIndex: number;
  actionKind: ExplorationAction["kind"];
  url: string;
  consoleErrors: string[];
  failedRequests: ExplorationFailedRequest[];
  screenshotBase64: string | null;
  domSnapshotHash: string;
};

export type ExplorationStepRecord = {
  action: ExplorationAction;
  guard: { allowed: boolean; reason: string | null };
  outcome: "applied" | "blocked" | "skipped" | "error";
  message: string | null;
  capture: ExplorationStepCapture | null;
};

export type ExplorationCandidateBreak = {
  kind: "console_error" | "failed_request";
  fingerprint: string;
  message: string;
};

export type ExplorationHarnessStopReason =
  | "completed"
  | "planner_finished"
  | "max_steps"
  | "max_pages"
  | "max_wall_time"
  | "disabled"
  | "concurrency_denied"
  | "cancelled"
  | "error";

export type ExplorationHarnessResult = {
  stopReason: ExplorationHarnessStopReason;
  steps: ExplorationStepRecord[];
  visitedUrls: string[];
  candidateBreaks: ExplorationCandidateBreak[];
  confirmedBreaks: ExplorationCandidateBreak[];
  durationMs: number;
};

/** Pluggable source of the next exploration action (rule-based today, AI planner later). */
export type ExplorationPlanner = {
  nextAction(input: ExplorationPlannerContext): ExplorationAction | null;
  /** Called after a step is applied so planners can update internal state. */
  observeStep?(input: ExplorationPlannerObserve): void;
};

export type ExplorationPlannerContext = {
  startUrl: string;
  origin: string;
  currentUrl: string;
  visitedUrls: ReadonlySet<string>;
  usedTargetKeys: ReadonlySet<string>;
  interactables: ExplorationInteractable[];
  stepsTaken: number;
};

export type ExplorationPlannerObserve = {
  action: ExplorationAction;
  outcome: ExplorationStepRecord["outcome"];
  urlAfter: string | null;
};