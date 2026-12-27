import { z } from "zod";

function strictObject<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).strict();
}

export const networkModeSchema = z.enum(["public-staging", "dev-fixture"]);
export type NetworkMode = z.infer<typeof networkModeSchema>;

export const runStatusSchema = z.enum([
  "queued",
  "preflight",
  "executing",
  "paused",
  "completed",
  "failed",
  "cancelled",
  "blocked",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const terminalRunStatuses = [
  "completed",
  "failed",
  "cancelled",
  "blocked",
] as const satisfies readonly RunStatus[];

export function isTerminalRunStatus(status: RunStatus): boolean {
  return (terminalRunStatuses as readonly string[]).includes(status);
}

export const executionOutcomeSchema = z.enum([
  "pass",
  "fail",
  "blocked",
  "inconclusive",
  "cancelled",
  "timeout",
]);
export type ExecutionOutcome = z.infer<typeof executionOutcomeSchema>;

const locatorCssSchema = z
  .string()
  .min(1)
  .max(400)
  .refine((value) => !/[;{}<>]/.test(value), "CSS selector is not allowed.");

export const locatorSchema = strictObject({
  role: z.string().min(1).max(80).optional(),
  name: z.string().min(1).max(200).optional(),
  label: z.string().min(1).max(200).optional(),
  testId: z.string().min(1).max(200).optional(),
  css: locatorCssSchema.optional(),
});
export type Locator = z.infer<typeof locatorSchema>;

const pathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((path) => isSafeRelativePath(path), "Path must stay on the approved origin.");

export const dslStepSchema = z.discriminatedUnion("op", [
  strictObject({ op: z.literal("navigate"), path: pathSchema }),
  strictObject({ op: z.literal("click"), locator: locatorSchema }),
  strictObject({
    op: z.literal("fill"),
    locator: locatorSchema,
    value: z.string().max(500).optional(),
    valueRef: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{0,80}$/)
      .optional(),
  }),
  strictObject({
    op: z.literal("fillStable"),
    locator: locatorSchema,
    value: z.string().max(500).optional(),
    valueRef: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{0,80}$/)
      .optional(),
  }),
  strictObject({ op: z.literal("assertVisible"), locator: locatorSchema }),
  strictObject({
    op: z.literal("assertText"),
    locator: locatorSchema,
    text: z.string().min(1).max(500),
  }),
  strictObject({ op: z.literal("assertUrl"), path: pathSchema }),
  strictObject({ op: z.literal("assertNotOnPath"), path: pathSchema }),
  strictObject({ op: z.literal("assertNoLoginError") }),
  strictObject({
    op: z.literal("waitForLoginOutcome"),
    path: pathSchema,
    timeoutMs: z.number().int().min(100).max(10_000),
  }),
  strictObject({
    op: z.literal("screenshot"),
    name: z.string().regex(/^[a-z0-9-]{1,40}$/),
  }),
  strictObject({
    op: z.literal("waitFor"),
    locator: locatorSchema,
    timeoutMs: z.number().int().min(100).max(10_000),
  }),
]);
export type DslStep = z.infer<typeof dslStepSchema>;

export const dslSchema = strictObject({
    version: z.literal(1),
    name: z.string().min(1).max(200),
    steps: z.array(dslStepSchema).min(1).max(30),
    limits: strictObject({
      timeoutMs: z.number().int().min(500).max(120_000),
      maxActions: z.number().int().min(1).max(40),
    }),
    risk: z.enum(["read_only", "approved_staging_mutation"]),
  })
  .superRefine((dsl, ctx) => {
    dsl.steps.forEach((step, index) => {
      if ("locator" in step && !isValidLocator(step.locator)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, "locator"],
          message: "Use exactly one of role+name, label, testId, or css.",
        });
      }
      if (step.op === "fill") {
        const modes = [step.value !== undefined, step.valueRef !== undefined].filter(Boolean);
        if (modes.length !== 1) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index],
            message: "Fill requires exactly one of value or valueRef.",
          });
        }
      }
    });
    if (dsl.steps.length > dsl.limits.maxActions) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "Step count exceeds maxActions.",
      });
    }
  });
export type Dsl = z.infer<typeof dslSchema>;

export function isSafeRelativePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return false;
  if (path.includes("..") || path.includes("?") || path.includes("#")) return false;
  return /^\/[A-Za-z0-9._~/-]*$/.test(path);
}

export function isValidLocator(locator: Locator): boolean {
  const roleMode = Boolean(locator.role || locator.name);
  const labelMode = Boolean(locator.label);
  const testIdMode = Boolean(locator.testId);
  const cssMode = Boolean(locator.css);
  const modes = [roleMode, labelMode, testIdMode, cssMode].filter(Boolean).length;
  if (modes !== 1) return false;
  if (roleMode && (!locator.role || !locator.name)) return false;
  return true;
}

export function parseDsl(input: unknown): { ok: true; dsl: Dsl } | { ok: false; message: string } {
  const parsed = dslSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  return { ok: true, dsl: parsed.data };
}

export const policyDocumentSchema = strictObject({
  version: z.literal(1),
  mode: networkModeSchema,
  allowedOrigins: z.array(z.string().url()).min(1).max(5),
  allowedRisks: z.array(z.enum(["read_only", "approved_staging_mutation"])).min(1),
  maxRequests: z.number().int().min(1).max(100),
  maxResponseBytes: z.number().int().min(1_024).max(5_000_000),
});
export type PolicyDocument = z.infer<typeof policyDocumentSchema>;

export const activityTypeSchema = z.enum([
  "run.queued",
  "run.started",
  "run.paused",
  "run.completed",
  "run.failed",
  "run.blocked",
  "run.cancelled",
  "test.completed",
  "instruction.noted",
  "policy.rejected",
]);
export type ActivityType = z.infer<typeof activityTypeSchema>;

export type LayoutBox = {
  id: string;
  selector: string;
  role: string | null;
  name: string | null;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  interactive: boolean;
};

export type StepObservation = {
  sequence: number;
  action: string;
  observation: string;
  outcome: "pass" | "fail" | "blocked" | "cancelled" | "error";
  elapsedMs: number;
  /** Offset from the start of a browser video capture, when recording is enabled. */
  videoOffsetMs?: number;
  screenshotBase64?: string;
  screenshotName?: string;
  /** Measured boxes from the same screenshot. Not a second capture engine. */
  layout?: LayoutBox[];
};

export type ApprovedViewport = { width: number; height: number };

export const JOURNEY_VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  runnerDefault: { width: 1280, height: 720 },
} as const;

export function approvedViewport(value: { width: number; height: number } | null | undefined): ApprovedViewport | null {
  if (!value) return JOURNEY_VIEWPORTS.runnerDefault;
  const match = Object.values(JOURNEY_VIEWPORTS).find(
    (viewport) => viewport.width === value.width && viewport.height === value.height,
  );
  return match ?? null;
}

export type ExecutionDiagnostics = {
  finalUrl: string;
  /** Password values are redacted; size capped for classification only. */
  htmlExcerpt: string;
  hasStorageState: boolean;
};

export type ExecutionResult = {
  outcome: ExecutionOutcome;
  failureCategory: string | null;
  durationMs: number;
  evidenceStatus: "complete" | "incomplete";
  blockedRequests: string[];
  steps: StepObservation[];
  sandbox: "enabled" | "unavailable";
  /** Present only on the runner response. Callers must encrypt it and omit it from logs. */
  storageState?: string;
  /** Short webm clip for failed step runs when recording succeeded. Omitted on public scans. */
  recording?: import("./recording").ExecutionRecording | null;
  /** Optional page snapshot for login verification; omit from logs. */
  diagnostics?: ExecutionDiagnostics;
};

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    retryable: boolean;
    requestId: string;
    details?: Record<string, string>;
  };
};

export function apiError(
  code: string,
  message: string,
  status: number,
  retryable = false,
  details?: Record<string, string>,
): Response {
  const body: ApiErrorBody = {
    error: {
      code,
      message,
      retryable,
      requestId: crypto.randomUUID(),
      ...(details ? { details } : {}),
    },
  };
  return Response.json(body, { status });
}

export * from "./recording";
export * from "./exploration-step";
