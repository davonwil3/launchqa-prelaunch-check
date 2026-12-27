import type { IdSource } from "./ids";
import { resolveFixPreviewContext, visualCaptureForPreview } from "./scan-fix-preview";
import { recommendationFromIssue, type UxRecommendation } from "./ux-recommendation";
import {
  shouldIgnoreClippedBox,
  shouldIgnoreContrastBox,
  shouldIgnoreOverlapPair,
  shouldIgnoreViewportOverflow,
} from "./visual-layout-heuristics";
import { documentHasHorizontalOverflow } from "./page-layout-metrics";
import { safeContrastForegroundChange } from "./contrast-fix";
import {
  collapseRepeatedVisualIssues,
  layoutMetricsForCapture,
  publicScanClippingIssues,
  publicScanContrastIssues,
  publicScanCookieBannerCoverIssue,
  publicScanOverlapIssues,
  publicScanOverflowIssues,
} from "./visual-public-scan";
import type {
  ActivityEvent,
  FindingRecord,
  LayoutChange,
  QaState,
  RepairPreview,
  Severity,
  UxProposal,
  UxVerification,
  VisualArtifact,
  VisualBox,
  VisualCapture,
  VisualCategory,
  VisualComparison,
  VisualMask,
  VisualPolicy,
  VisualRegion,
  VisualReviewJob,
  VisualViewport,
  ImageConceptStatus,
} from "./state";

const PRESERVED = [
  "Do not remove necessary fields.",
  "Do not change validation, permissions, or checkout logic.",
  "Do not treat a generated preview as proof the application changed.",
];

const ALLOWED_CSS = new Set([
  "max-width",
  "width",
  "left",
  "top",
  "right",
  "bottom",
  "overflow-wrap",
  "display",
  "gap",
  "padding",
  "margin",
  "color",
  "background-color",
  "outline",
  "font-size",
  "position",
]);

const PNG_PREFIX = "iVBORw0KGgo";
const PREVIEW_COST_CENTS = 1;

export function layoutChangesFingerprint(changes: LayoutChange[]): string {
  const normalized = [...changes]
    .map((change) => ({
      selector: change.selector,
      property: change.property,
      value: change.value,
    }))
    .sort((a, b) => {
      const bySelector = a.selector.localeCompare(b.selector);
      if (bySelector !== 0) return bySelector;
      const byProperty = a.property.localeCompare(b.property);
      if (byProperty !== 0) return byProperty;
      return a.value.localeCompare(b.value);
    });
  return JSON.stringify(normalized);
}

export function findCachedRepairPreview(
  state: QaState,
  findingId: string,
  changes: LayoutChange[],
): RepairPreview | null {
  const fingerprint = layoutChangesFingerprint(changes);
  return (
    [...state.repairPreviews]
      .reverse()
      .find(
        (item) =>
          item.findingId === findingId && item.status === "ready" && item.changeFingerprint === fingerprint,
      ) ?? null
  );
}
const IMAGE_CONCEPT_COST_CENTS = 10;
const POSITION_TOLERANCE = 2;

export type VisualEnv = Record<string, string | undefined>;

export type VisualCommand = "signup" | "layout" | "mobile";

export type FixPackage = {
  findingId: string;
  beforeImageRef: string | null;
  previewId: string | null;
  region: VisualRegion | null;
  explanation: string;
  componentPaths: string[] | null;
  componentPathsNote: string;
  changes: LayoutChange[];
  preserved: string[];
  acceptance: string[];
  githubSent: false;
  message: string;
};

export type SandboxPreview = {
  html: string | null;
  status: RepairPreview["status"];
  reason: string | null;
  strippedUnsafe: boolean;
  method: RepairPreview["method"];
};

export type LiveScreenshotPreview = {
  afterScreenshotBase64: string;
  method: "live_screenshot";
};

const NAMED_ROLES = new Set(["button", "link", "textbox", "checkbox", "radio", "combobox"]);

export function visualCommand(text: string): VisualCommand | null {
  const lower = text.trim().toLowerCase();
  if (/review my signup ux|signup ux/.test(lower)) return "signup";
  if (/better layout|show me a better/.test(lower)) return "layout";
  if (/check this on mobile|on mobile/.test(lower)) return "mobile";
  return null;
}

export function redactVisualText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]")
    .replace(/\b(bearer|token|api[_-]?key|password|secret)\b\s*[:=]?\s*\S+/gi, "[redacted]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted]")
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, "[redacted]");
}

export function readVisualArtifact(state: QaState, id: string): VisualArtifact | null {
  const artifact = state.visualArtifacts.find((item) => item.id === id && !item.deletedAt && item.bytesBase64);
  return artifact ?? null;
}

function event(
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    type: string;
    summary: string;
    detail: string;
    at: string;
    fixture: boolean;
    groupId: string;
  },
): ActivityEvent {
  return {
    id: ids.next("act"),
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    type: input.type,
    summary: input.summary,
    detail: input.detail,
    occurredAt: input.at,
    fixture: input.fixture,
    groupId: input.groupId,
  };
}

function pushEvent(state: QaState, item: ActivityEvent): QaState {
  return { ...state, activity: [...state.activity, item] };
}

export function groupVisualActivity(events: ActivityEvent[]): Array<{
  id: string;
  groupId: string;
  applicationId: string | null;
  applicationName: string | null;
  summary: string;
  detail: string;
  occurredAt: string;
  steps: Array<{ id: string; text: string; at: string }>;
}> {
  const groups = new Map<string, ActivityEvent[]>();
  for (const item of events) {
    if (!item.groupId) continue;
    if (!/^(visual|ux|preview|proposal)\./.test(item.type)) continue;
    const list = groups.get(item.groupId) ?? [];
    list.push(item);
    groups.set(item.groupId, list);
  }
  return [...groups.values()].map((items) => {
    const ordered = [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    const latest = ordered[ordered.length - 1] ?? ordered[0]!;
    return {
      id: latest.groupId ?? latest.id,
      groupId: latest.groupId ?? latest.id,
      applicationId: latest.applicationId,
      applicationName: latest.applicationName,
      summary: ordered[0]?.summary ?? latest.summary,
      detail: latest.detail,
      occurredAt: latest.occurredAt,
      steps: ordered.map((item) => ({ id: item.id, text: `${item.type}: ${item.summary}`, at: item.occurredAt })),
    };
  });
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function cleanCapture(raw: VisualCapture): VisualCapture | null {
  if (!raw || raw.authorized !== true) return null;
  let url: URL;
  try {
    url = new URL(raw.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!raw.viewport || !Number.isFinite(raw.viewport.width) || !Number.isFinite(raw.viewport.height)) return null;
  if (!raw.stateKey || !raw.build || !raw.browser) return null;
  const boxes = (raw.boxes ?? []).flatMap((box) => {
    if (!box || typeof box.selector !== "string" || !box.selector.trim()) return [];
    const text = redactVisualText(String(box.text ?? ""));
    const name = box.name == null ? null : redactVisualText(String(box.name));
    return [
      {
        ...box,
        id: String(box.id || box.selector),
        selector: box.selector.trim().slice(0, 200),
        role: box.role ?? null,
        name,
        text,
        x: finite(box.x),
        y: finite(box.y),
        width: Math.max(0, finite(box.width)),
        height: Math.max(0, finite(box.height)),
        color: box.color ?? null,
        background: box.background ?? null,
      },
    ];
  });
  const screenshot = typeof raw.screenshotBase64 === "string" && raw.screenshotBase64.replace(/\s/g, "").startsWith(PNG_PREFIX)
    ? raw.screenshotBase64.replace(/\s/g, "")
    : null;
  return {
    ...raw,
    url: url.toString(),
    title: redactVisualText(raw.title || "Untitled page"),
    screenshotBase64: screenshot,
    boxes,
    masks: raw.masks ?? [],
    formValues: Object.fromEntries(Object.keys(raw.formValues ?? {}).map((key) => [key, "[redacted]"])),
    intentionalChange: raw.intentionalChange ?? null,
    deviceScale: finite(raw.deviceScale, 1) || 1,
    fixture: raw.fixture === true,
  };
}

function centerInside(box: VisualBox, mask: VisualMask): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return cx >= mask.x && cx <= mask.x + mask.width && cy >= mask.y && cy <= mask.y + mask.height;
}

function isMasked(capture: VisualCapture, box: VisualBox): boolean {
  return capture.masks.some((mask) => centerInside(box, mask));
}

function luminance(hex: string): number | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function contrastRatio(foreground: string | null | undefined, background: string | null | undefined): number | null {
  if (!foreground || !background) return null;
  const first = luminance(foreground);
  const second = luminance(background);
  if (first == null || second == null) return null;
  const [hi, lo] = first > second ? [first, second] : [second, first];
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastTarget(box: VisualBox): number {
  return (box.fontSize ?? 16) >= 18 ? 3 : 4.5;
}

type Issue = {
  fingerprint: string;
  category: VisualCategory;
  objectivity: "objective" | "subjective";
  sourceRule: string;
  severity: Severity;
  title: string;
  summary: string;
  whyItMatters: string;
  expected: string;
  actual: string;
  impact: string;
  region: VisualRegion;
  viewport: VisualViewport;
  stateKey: string;
  build: string;
  captureId: string;
  changes: LayoutChange[];
  acceptance: string[];
  rationale: string;
  blocking: boolean;
};

function regionOf(box: VisualBox): VisualRegion {
  return { selector: box.selector, x: box.x, y: box.y, width: box.width, height: box.height };
}

function overflows(box: VisualBox, viewport: VisualViewport): boolean {
  const past = box.x + box.width > viewport.width + 1 || box.y + box.height > viewport.height + 1 || box.x < -1 || box.y < -1;
  const scroll = (box.scrollWidth ?? box.width) > box.width + 1 || (box.scrollHeight ?? box.height) > box.height + 1;
  return past || scroll;
}

function isPrimary(box: VisualBox): boolean {
  return box.role === "button" && /submit|sign up|create account|continue|pay|checkout/i.test(`${box.name ?? ""} ${box.text}`);
}

function desktopSelectors(captures: VisualCapture[]): Set<string> {
  const fit = new Set<string>();
  for (const capture of captures) {
    if (capture.viewport.label === "mobile") continue;
    for (const box of capture.boxes) {
      if (!isMasked(capture, box) && !overflows(box, capture.viewport)) {
        fit.add(`${capture.stateKey}|${box.selector}`);
      }
    }
  }
  return fit;
}

function issuesForCapture(capture: VisualCapture, captureId: string, desktopFit: Set<string>): Issue[] {
  const issues: Issue[] = [];
  const visible = capture.boxes.filter((box) => !isMasked(capture, box));
  for (const box of visible) {
    if (overflows(box, capture.viewport) && !shouldIgnoreViewportOverflow(box, capture.viewport)) {
      const responsive = capture.viewport.label === "mobile" && desktopFit.has(`${capture.stateKey}|${box.selector}`);
      const blocking = isPrimary(box);
      issues.push({
        fingerprint: `overflow|${capture.stateKey}|${capture.viewport.label}|${box.selector}`,
        category: "visual_defect",
        objectivity: "objective",
        sourceRule: responsive ? "responsiveness" : "overflow",
        severity: blocking ? "critical" : "high",
        title: responsive
          ? `${box.name || box.selector} overflows on mobile`
          : `${box.name || box.selector} is clipped by the viewport`,
        summary: responsive
          ? `${box.selector} fits the desktop viewport and extends past the ${capture.viewport.width}px mobile viewport.`
          : `${box.selector} extends outside the ${capture.viewport.width}×${capture.viewport.height} viewport.`,
        whyItMatters: blocking
          ? "The primary action is not fully visible, so people can miss the control that continues this workflow."
          : "Content that sits outside the viewport is hidden without a way to reach it.",
        expected: "The element is fully inside the viewport.",
        actual: `Measured box x=${box.x} width=${box.width} on a ${capture.viewport.width}px viewport.`,
        impact: blocking ? "The signup or checkout action cannot be used as shown." : "Part of the page is unreachable at this size.",
        region: regionOf(box),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: [
          { selector: box.selector, property: "left", value: "16px" },
          { selector: box.selector, property: "max-width", value: `${Math.max(0, capture.viewport.width - 32)}px` },
          { selector: box.selector, property: "overflow-wrap", value: "anywhere" },
        ],
        acceptance: [`${box.selector} is fully inside the ${capture.viewport.label} viewport.`],
        rationale: "Keep the control, and let it use the width that was measured.",
        blocking,
      });
    }
    if (box.clipped && !shouldIgnoreClippedBox(box)) {
      issues.push({
        fingerprint: `clip|${capture.stateKey}|${box.selector}`,
        category: "visual_defect",
        objectivity: "objective",
        sourceRule: "clipping",
        severity: "high",
        title: `${box.name || box.selector} clips its content`,
        summary: `${box.selector} is marked clipped. The measured content is larger than the visible box.`,
        whyItMatters: "Clipped content cannot be read or operated.",
        expected: "Content is visible inside the element.",
        actual: "The capture marked this element as clipped.",
        impact: "People cannot see the clipped part of this control.",
        region: regionOf(box),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: [
          { selector: box.selector, property: "overflow-wrap", value: "anywhere" },
          { selector: box.selector, property: "max-width", value: "100%" },
        ],
        acceptance: [`${box.selector} is not clipped.`],
        rationale: "Show the existing content. Do not remove it.",
        blocking: false,
      });
    }
    const ratio = !shouldIgnoreContrastBox(box) ? contrastRatio(box.color, box.background) : null;
    if (ratio != null && ratio < contrastTarget(box)) {
      issues.push({
        fingerprint: `contrast|${capture.stateKey}|${box.selector}`,
        category: "accessibility",
        objectivity: "objective",
        sourceRule: "contrast",
        severity: "high",
        title: `${box.name || box.text || box.selector} contrast is below the measurable threshold`,
        summary: `Measured contrast for ${box.selector} is ${ratio.toFixed(2)}:1. The threshold used here is ${contrastTarget(box)}:1.`,
        whyItMatters: "Text below this contrast is hard to read. This is a measured check, not a design preference.",
        expected: `Contrast is at least ${contrastTarget(box)}:1 where both colors are measurable.`,
        actual: `${box.color} on ${box.background} measures ${ratio.toFixed(2)}:1.`,
        impact: "People cannot reliably read this text.",
        region: regionOf(box),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: (() => {
          const safe = safeContrastForegroundChange({
            foreground: box.color ?? null,
            background: box.background ?? null,
            measuredRatio: ratio,
            minimumRatio: contrastTarget(box),
          });
          return safe ? [{ selector: box.selector, property: safe.property, value: safe.value }] : [];
        })(),
        acceptance: [`Contrast for ${box.selector} is at least ${contrastTarget(box)}:1.`],
        rationale: "Adjust only the measured colors so the existing text meets the threshold.",
        blocking: false,
      });
    }
    if (
      box.interactive !== false &&
      box.role &&
      NAMED_ROLES.has(box.role) &&
      !(box.name ?? "").trim() &&
      box.visibleAtCenter !== false
    ) {
      issues.push({
        fingerprint: `name|${capture.stateKey}|${box.selector}`,
        category: "accessibility",
        objectivity: "objective",
        sourceRule: "accessible_name",
        severity: "high",
        title: `${box.selector} has no accessible name`,
        summary: `The ${box.role} at ${box.selector} has an empty accessible name in the capture.`,
        whyItMatters: "A control without a name is not announced to assistive technology.",
        expected: "Interactive controls expose an accessible name.",
        actual: "The accessible name is empty.",
        impact: "People using assistive technology cannot tell what the control does.",
        region: regionOf(box),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: [],
        acceptance: [`${box.selector} has a non-empty accessible name.`],
        rationale: "Add a name for the existing control. Do not remove the control.",
        blocking: false,
      });
    }
    if (box.focusable && box.focusVisible === false) {
      issues.push({
        fingerprint: `focus|${capture.stateKey}|${box.selector}`,
        category: "accessibility",
        objectivity: "objective",
        sourceRule: "focus_visible",
        severity: "high",
        title: `${box.name || box.selector} has no visible focus`,
        summary: `${box.selector} is focusable and the capture says focus is not visible.`,
        whyItMatters: "Keyboard users cannot see which control is active.",
        expected: "Focusable elements show a visible focus indicator.",
        actual: "focusVisible is false on this capture.",
        impact: "Keyboard users can lose their place in the form.",
        region: regionOf(box),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: [{ selector: box.selector, property: "outline", value: "2px solid #1a1a1a" }],
        acceptance: [`${box.selector} shows a visible focus indicator.`],
        rationale: "Add a visible outline. Do not remove the control.",
        blocking: false,
      });
    }
  }
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i]!;
      const b = visible[j]!;
      if (shouldIgnoreOverlapPair(a, b)) continue;
      if (!a.interactive && !b.interactive && a.role !== "button" && b.role !== "button") continue;
      const overlap = intersectionRatio(a, b);
      if (overlap <= 0.4) continue;
      const selector = a.selector < b.selector ? `${a.selector}|${b.selector}` : `${b.selector}|${a.selector}`;
      issues.push({
        fingerprint: `overlap|${capture.stateKey}|${selector}`,
        category: "visual_defect",
        objectivity: "objective",
        sourceRule: "overlap",
        severity: "high",
        title: `${a.selector} overlaps ${b.selector}`,
        summary: `The boxes overlap by ${Math.round(overlap * 100)}% of the smaller box.`,
        whyItMatters: "Overlapping controls hide each other's hit target.",
        expected: "Interactive elements do not cover one another.",
        actual: `${a.selector} and ${b.selector} intersect.`,
        impact: "One of the controls cannot be used reliably.",
        region: regionOf(a),
        viewport: capture.viewport,
        stateKey: capture.stateKey,
        build: capture.build,
        captureId,
        changes: [{ selector: b.selector, property: "top", value: `${a.y + a.height + 8}px` }],
        acceptance: [`${a.selector} and ${b.selector} do not overlap.`],
        rationale: "Separate the existing controls. Do not remove either one.",
        blocking: false,
      });
    }
  }
  const fields = visible.filter((box) => box.role === "textbox" && (box.name ?? "").trim());
  const named = fields.filter((box, index) =>
    fields.some((other, otherIndex) => {
      if (index === otherIndex) return false;
      const a = (box.name ?? "").toLowerCase();
      const b = (other.name ?? "").toLowerCase();
      return a.includes(b) || b.includes(a);
    }),
  );
  const submit = visible.find((box) => box.role === "button");
  if (named.length >= 2 && submit) {
    const box = named[0]!;
    issues.push({
      fingerprint: `confusing_form|${capture.stateKey}|fields`,
      category: "ux_suggestion",
      objectivity: "subjective",
      sourceRule: "confusing_form",
      severity: "low",
      title: "Name and full name ask for overlapping information",
      summary: `The form still submits. ${named.map((item) => item.name).join(" and ")} ask for similar information without explaining the difference.`,
        whyItMatters: "This is a suggestion about clarity. It is not a measured defect.",
      expected: "Each field explains what it asks for. Necessary fields stay.",
      actual: "The fields are present and usable, and their names overlap.",
      impact: "A person can still complete the form. They may hesitate on which name to enter.",
      region: regionOf(box),
      viewport: capture.viewport,
      stateKey: capture.stateKey,
      build: capture.build,
      captureId,
      changes: [{ selector: box.selector, property: "gap", value: "12px" }],
      acceptance: [
        "Name and Full name both remain.",
        "Validation, permissions, and checkout logic stay the same.",
      ],
      rationale: "Explain the difference between the existing fields. Do not remove either field.",
      blocking: false,
    });
  }
  return issues;
}

function recommendationFromVisualIssue(issue: Issue): UxRecommendation {
  return recommendationFromIssue({
    stateKey: issue.stateKey,
    region: issue.region,
    summary: issue.summary,
    whyItMatters: issue.whyItMatters,
    rationale: issue.rationale,
    acceptance: issue.acceptance,
    changes: issue.changes,
    effort: issue.objectivity === "subjective" ? "S" : "M",
    confidence: issue.objectivity === "subjective" ? "medium" : "high",
  });
}

function intersectionRatio(a: VisualBox, b: VisualBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const area = width * height;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller <= 0) return 0;
  return area / smaller;
}

/** Horizontal overflow only. Content below the fold is normal scrolling, not a public-scan defect. */
function overflowsHorizontally(box: VisualBox, viewport: VisualViewport): boolean {
  if (box.x + box.width > viewport.width + 1) return true;
  if (box.x < -1) return true;
  if ((box.scrollWidth ?? 0) > viewport.width + 1) return true;
  return false;
}

const PUBLIC_SCAN_RULES = new Set(["overflow", "responsiveness", "clipping", "contrast", "overlap"]);

export type ScanVisualIssue = {
  sourceRule: string;
  severity: Severity;
  description: string;
  viewportLabel: string;
  viewportWidth: number;
  viewportHeight: number;
  selector: string;
  accessibleName?: string | null;
  accessibleRole?: string | null;
  foreground?: string | null;
  background?: string | null;
  measuredRatio?: number | null;
  minimumRatio?: number | null;
};

/**
 * Layout and contrast findings for a read-only public scan.
 * Uses the same measurements as a visual review, and keeps only overlap,
 * horizontal overflow, clipped content, and low contrast.
 */
export function scanVisualIssues(captures: VisualCapture[]): ScanVisualIssue[] {
  const prepared: VisualCapture[] = [];
  for (const raw of captures) {
    const capture = cleanCapture(raw);
    if (capture) prepared.push(capture);
  }
  const desktopCaptureByState = new Map<string, VisualCapture>();
  for (const capture of prepared) {
    if (capture.viewport.label !== "desktop") continue;
    desktopCaptureByState.set(capture.stateKey, capture);
  }
  const issues: ScanVisualIssue[] = [];
  for (const capture of prepared) {
    const desktop = desktopCaptureByState.get(capture.stateKey);
    const desktopFits =
      desktop != null && !documentHasHorizontalOverflow(layoutMetricsForCapture(desktop));
    const bannerCover = publicScanCookieBannerCoverIssue(capture);
    issues.push(
      ...publicScanOverflowIssues(capture, desktopFits),
      ...publicScanClippingIssues(capture),
      ...publicScanContrastIssues(capture),
      ...publicScanOverlapIssues(capture),
      ...(bannerCover ? [bannerCover] : []),
    );
  }
  return collapseRepeatedVisualIssues(issues);
}

function baselineBoxes(capture: VisualCapture) {
  return capture.boxes.map((box) => ({
    selector: box.selector,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    color: box.color ?? null,
    background: box.background ?? null,
    text: box.text,
    masked: isMasked(capture, box),
  }));
}

function boxesMatch(current: ReturnType<typeof baselineBoxes>, previous: ReturnType<typeof baselineBoxes>, masked: boolean): boolean {
  const left = current.filter((box) => box.masked === masked);
  const right = previous.filter((box) => box.masked === masked);
  if (left.length !== right.length) return false;
  return left.every((box) => {
    const other = right.find((item) => item.selector === box.selector);
    if (!other) return false;
    if (masked) return box.text === other.text;
    return (
      Math.abs(box.x - other.x) <= POSITION_TOLERANCE &&
      Math.abs(box.y - other.y) <= POSITION_TOLERANCE &&
      Math.abs(box.width - other.width) <= POSITION_TOLERANCE &&
      Math.abs(box.height - other.height) <= POSITION_TOLERANCE &&
      box.color === other.color &&
      box.background === other.background &&
      box.text === other.text
    );
  });
}

export function safeChanges(changes: LayoutChange[]): { changes: LayoutChange[]; stripped: boolean } {
  const kept: LayoutChange[] = [];
  let stripped = false;
  for (const change of changes) {
    const property = change.property.trim().toLowerCase();
    const value = change.value.trim();
    const unsafe = /url\s*\(|javascript:|expression\s*\(|@import|https?:|data:/i.test(value);
    if (!ALLOWED_CSS.has(property) || unsafe || value.length > 80 || /[<>"']/.test(value)) {
      stripped = true;
      continue;
    }
    kept.push({ selector: change.selector, property, value });
  }
  return { changes: kept, stripped };
}

function applyChange(box: VisualBox, change: LayoutChange, viewport: VisualViewport): VisualBox {
  const next = { ...box };
  if (change.selector !== box.selector) return next;
  if (change.property === "left") next.x = Number.parseFloat(change.value) || 16;
  if (change.property === "top") next.y = Number.parseFloat(change.value) || next.y;
  if (change.property === "max-width" || change.property === "width") {
    const parsed = change.value.endsWith("%") ? viewport.width : Number.parseFloat(change.value);
    if (Number.isFinite(parsed)) next.width = Math.min(next.width, parsed);
  }
  if (change.property === "color") next.color = change.value;
  if (change.property === "background-color") next.background = change.value;
  if (next.x + next.width > viewport.width) next.width = Math.max(0, viewport.width - next.x);
  return next;
}

export function renderSandboxPreview(input: {
  capture: VisualCapture;
  changes: LayoutChange[];
  sourceScreenshotId: string | null;
}): SandboxPreview {
  const original = JSON.stringify(input.capture);
  const capture = cleanCapture(input.capture);
  if (!capture) {
    return {
      html: null,
      status: "unavailable",
      reason: "The capture is missing or not authorized, so no preview was rendered.",
      strippedUnsafe: false,
      method: "sandbox_html",
    };
  }
  const safe = safeChanges(input.changes);
  let boxes = capture.boxes.map((box) => ({ ...box }));
  for (const change of safe.changes) {
    boxes = boxes.map((box) => applyChange(box, change, capture.viewport));
  }
  const styleBoxes = boxes
    .map((box) => {
      const color = box.color && /^#[0-9a-f]{6}$/i.test(box.color) ? box.color : "#1a1a1a";
      const background = box.background && /^#[0-9a-f]{6}$/i.test(box.background) ? box.background : "transparent";
      return `.b${cssId(box.id)}{left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;color:${color};background:${background}}`;
    })
    .join("");
  const applied = safe.changes
    .map((change) => {
      const selector = change.selector.replace(/[^a-z0-9_#.:\-[\]=" ]/gi, "");
      if (!selector) return "";
      return `${selector}{${change.property}:${change.value}}`;
    })
    .join("");
  const body = boxes
    .map((box) => `<div class="box b${cssId(box.id)}">${escapeHtml(box.text || box.name || "")}</div>`)
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{position:relative;width:${capture.viewport.width}px;height:${capture.viewport.height}px;overflow:hidden} .box{position:absolute;box-sizing:border-box;overflow-wrap:anywhere}${styleBoxes}${applied}</style></head><body>${body}</body></html>`;
  if (JSON.stringify(input.capture) !== original) {
    throw new Error("Preview mutated the source capture.");
  }
  if (/<script|onerror\s*=|javascript:|url\s*\(|https?:/i.test(html)) {
    return {
      html: null,
      status: "unavailable",
      reason: "Unsafe markup was removed and the preview was not returned.",
      strippedUnsafe: true,
      method: "sandbox_html",
    };
  }
  return {
    html,
    status: "ready",
    reason: safe.stripped
      ? "Unsafe CSS was stripped before rendering. The preview uses the remaining allowlisted layout only."
      : capture.screenshotBase64
        ? null
        : "No screenshot was stored. This is a layout reconstruction from measured boxes, not a photograph of the page.",
    strippedUnsafe: safe.stripped,
    method: "sandbox_html",
  };
}

function cssId(value: string): string {
  return value.replace(/[^a-z0-9_-]/gi, "") || "box";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function rank(issue: Issue): number {
  const workflow = /signup|checkout|pay/.test(issue.stateKey) ? 0 : 20;
  const evidence = issue.objectivity === "objective" ? 0 : 10;
  const effort = issue.changes.length > 0 ? 0 : 5;
  const impact = issue.blocking ? 0 : issue.severity === "high" ? 2 : 6;
  return workflow + evidence + effort + impact;
}

function imageConcept(env: VisualEnv, policy: VisualPolicy, requested: boolean): ImageConceptStatus {
  if (!requested) return { status: "not_requested", reason: null, label: null };
  const enabled = policy.imageGeneration === "on" || env.LAUNCHQA_IMAGE_GENERATION === "1";
  if (!enabled) {
    return {
      status: "skipped",
      reason: "Image generation stays off until a customer asks for it. No concept image was created.",
      label: null,
    };
  }
  if (!env.LAUNCHQA_IMAGE_API_KEY?.trim()) {
    return {
      status: "skipped",
      reason: "Image generation key is missing. No concept image was created.",
      label: null,
    };
  }
  if (policy.previewBudgetCents - policy.spentCents < IMAGE_CONCEPT_COST_CENTS) {
    return {
      status: "skipped",
      reason: "Preview budget is exhausted. No concept image was created.",
      label: null,
    };
  }
  return {
    status: "skipped",
    reason: "Image generation is not called in this release. No concept image was created.",
    label: "AI concept — not implemented or verified.",
  };
}

function metrics(state: QaState, reviewId: string): { usefulSuggestionRate: number | null; falsePositiveRate: number | null } {
  const findings = state.findings.filter((finding) => finding.visualReviewId === reviewId);
  const suggestions = findings.filter((finding) => finding.category === "ux_suggestion");
  const objective = findings.filter((finding) => finding.objectivity === "objective");
  const approved = suggestions.filter((finding) => finding.proposalStatus === "approved" || finding.proposalStatus === "handed_off" || finding.proposalStatus === "verified").length;
  const dismissed = objective.filter((finding) => finding.status === "dismissed" || finding.proposalStatus === "dismissed").length;
  return {
    usefulSuggestionRate: suggestions.length === 0 ? null : approved / suggestions.length,
    falsePositiveRate: objective.length === 0 ? null : dismissed / objective.length,
  };
}

function withMetrics(state: QaState, reviewId: string): QaState {
  const next = metrics(state, reviewId);
  return {
    ...state,
    visualReviews: state.visualReviews.map((job) =>
      job.id === reviewId ? { ...job, ...next, previewCostCents: state.repairPreviews.filter((preview) => state.uxProposals.some((proposal) => proposal.id === preview.proposalId && proposal.reviewId === reviewId)).reduce((sum, preview) => sum + preview.costCents, 0) } : job,
    ),
  };
}

function makeFinding(
  ids: IdSource,
  input: {
    applicationId: string;
    applicationName: string;
    environmentId: string;
    issue: Issue;
    now: string;
    reviewId: string;
    fixture: boolean;
    screenshotId: string | null;
  },
): { finding: FindingRecord; proposal: UxProposal } {
  const findingId = ids.next("find");
  const proposalId = ids.next("prop");
  const subjective = input.issue.objectivity === "subjective";
  const finding: FindingRecord = {
    id: findingId,
    applicationId: input.applicationId,
    applicationName: input.applicationName,
    environmentId: input.environmentId,
    fingerprint: input.issue.fingerprint,
    title: input.issue.title,
    summary: input.issue.summary,
    whyItMatters: input.issue.whyItMatters,
    nextStep: subjective ? "Review the suggestion. Nothing is changed until you approve it." : "Send the fix package or verify a new build of the same screen.",
    severity: subjective ? "low" : input.issue.severity,
    severitySource: "approved_rule",
    status: subjective ? "candidate" : "confirmed",
    verification: subjective ? "needs_review" : "confirmed",
    reproducedCount: 1,
    reproductionRate: null,
    reportedTo: null,
    expected: input.issue.expected,
    actual: input.issue.actual,
    impact: input.issue.impact,
    reproSteps: [
      `Open ${input.issue.stateKey} at the ${input.issue.viewport.label} viewport (${input.issue.viewport.width}×${input.issue.viewport.height}).`,
      `Measure ${input.issue.region.selector}.`,
    ],
    hypothesis: null,
    deployment: input.issue.build,
    commit: null,
    oracleId: input.issue.sourceRule,
    workflowKey: `visual:${input.issue.stateKey}`,
    assertionSignature: input.issue.fingerprint,
    evidence: [
      {
        id: input.screenshotId ?? input.issue.captureId,
        title: input.screenshotId ? "Captured screenshot" : "No screenshot",
        detail: input.screenshotId
          ? "Screenshot stored for this authorized capture."
          : "No screenshot was stored. The finding uses measured layout only.",
        kind: input.screenshotId ? "screenshot" : "note",
        fixture: input.fixture,
      },
    ],
    fixture: input.fixture,
    createdAt: input.now,
    updatedAt: input.now,
    history: [{ at: input.now, label: "Recorded from a visual review.", actor: "launchqa" }],
    category: input.issue.category,
    objectivity: input.issue.objectivity,
    sourceRule: input.issue.sourceRule,
    region: input.issue.region,
    proposalStatus: "proposed",
    snoozedUntil: null,
    visualReviewId: input.reviewId,
    visualCaptureId: input.issue.captureId,
    visualStateKey: input.issue.stateKey,
    visualViewport: input.issue.viewport.label,
    viewportWidth: input.issue.viewport.width,
    viewportHeight: input.issue.viewport.height,
    uxRecommendation: recommendationFromVisualIssue(input.issue),
  };
  const proposal: UxProposal = {
    id: proposalId,
    findingId,
    reviewId: input.reviewId,
    version: 1,
    rationale: input.issue.rationale,
    changeSpec: input.issue.changes,
    constraints: PRESERVED,
    acceptance: input.issue.acceptance,
    approval: "pending",
    snoozedUntil: null,
    illustrative: true,
    executable: input.issue.changes.length > 0,
    createdAt: input.now,
  };
  return { finding, proposal };
}

export function reviewVisual(
  state: QaState,
  ids: IdSource,
  input: {
    applicationId: string;
    captures?: VisualCapture[];
    now: string;
    env?: VisualEnv;
    imageConcept?: boolean;
    configure?: Partial<Pick<VisualPolicy, "proactiveReview" | "previewBudgetCents" | "imageGeneration">>;
    action?: "delete";
    artifactIds?: string[];
  },
): { state: QaState; job: VisualReviewJob | null; error: string | null; status: number } {
  const application = state.applications.find((item) => item.id === input.applicationId);
  if (!application) return { state, job: null, error: "Application not found.", status: 404 };
  if (input.action === "delete") {
    const idsToDelete = new Set(input.artifactIds ?? []);
    const next = deleteArtifacts(state, ids, application, [...idsToDelete], input.now);
    const job: VisualReviewJob = {
      id: ids.next("vrev"),
      applicationId: application.id,
      status: "completed",
      message: "The requested visual artifacts were deleted and related text was redacted.",
      findingIds: [],
      comparisonIds: [],
      proposalIds: [],
      previewCostCents: 0,
      usefulSuggestionRate: null,
      falsePositiveRate: null,
      imageConcept: { status: "not_requested", reason: null, label: null },
      createdAt: input.now,
    };
    return { state: { ...next, visualReviews: [...next.visualReviews, job] }, job, error: null, status: 200 };
  }
  let current: QaState = {
    ...state,
    visualPolicy: {
      ...state.visualPolicy,
      ...input.configure,
      previewBudgetCents: input.configure?.previewBudgetCents ?? state.visualPolicy.previewBudgetCents,
    },
  };
  const rawCaptures = input.captures ?? [];
  if (rawCaptures.length === 0) {
    return { state: current, job: null, error: "An authorized page capture is required.", status: 422 };
  }
  const reviewId = ids.next("vrev");
  const comparisons: VisualComparison[] = [];
  const created: Issue[] = [];
  const seen = new Map<string, Issue>();
  let fixture = false;
  const preparedCaptures: VisualCapture[] = [];
  for (const raw of rawCaptures) {
    const snapshot = JSON.stringify(raw);
    const capture = cleanCapture(raw);
    if (JSON.stringify(raw) !== snapshot) {
      return { state, job: null, error: "The capture was not stored because reading it would have changed the source.", status: 422 };
    }
    if (!capture) {
      return { state: current, job: null, error: "A capture was rejected. It must be an authorized http(s) page with a viewport.", status: 422 };
    }
    preparedCaptures.push(capture);
  }
  const fit = desktopSelectors([
    ...current.visualCaptures.filter((item) => item.applicationId === application.id).map((item) => item.capture),
    ...preparedCaptures,
  ]);
  for (const capture of preparedCaptures) {
    fixture = fixture || capture.fixture === true;
    const captureId = ids.next("cap");
    const artifactId = capture.screenshotBase64 ? ids.next("art") : null;
    if (artifactId && capture.screenshotBase64) {
      current = {
        ...current,
        visualArtifacts: [
          ...current.visualArtifacts,
          {
            id: artifactId,
            applicationId: application.id,
            kind: "screenshot",
            mediaType: "image/png",
            bytesBase64: capture.screenshotBase64,
            deletedAt: null,
            createdAt: input.now,
          },
        ],
      };
    }
    current = {
      ...current,
      visualCaptures: [
        ...current.visualCaptures,
        {
          id: captureId,
          applicationId: application.id,
          build: capture.build,
          stateKey: capture.stateKey,
          viewportLabel: capture.viewport.label,
          artifactId,
          createdAt: input.now,
          capture,
        },
      ],
    };
    const environmentId = capture.environmentId || `env-${application.id}`;
    const baseline = current.visualBaselines.find(
      (item) =>
        item.applicationId === application.id &&
        item.stateKey === capture.stateKey &&
        item.viewportLabel === capture.viewport.label,
    );
    const geometry = baselineBoxes(capture);
    let result: VisualComparison["result"] = "no_baseline";
    let diffSummary = "No baseline was stored for this state and viewport yet.";
    if (baseline) {
      const stable = boxesMatch(geometry, baseline.boxes, false);
      const maskedSame = boxesMatch(geometry, baseline.boxes, true);
      if (stable && !maskedSame) {
        result = "masked_stable";
        diffSummary = "Changes sit inside approved masks. They were not treated as defects.";
      } else if (stable) {
        result = "match";
        diffSummary = "Unmasked layout matches the baseline within 2px.";
      } else if (capture.intentionalChange?.kind === "theme") {
        result = "intentional";
        diffSummary = capture.intentionalChange.note || "Marked as an intentional theme change. Not filed as a defect.";
      } else {
        result = "needs_clarification";
        diffSummary = "Unmasked layout differs from the baseline. That difference is not automatically a defect.";
      }
    }
    const comparison: VisualComparison = {
      id: ids.next("cmp"),
      reviewId,
      baselineId: baseline?.id ?? null,
      applicationId: application.id,
      stateKey: capture.stateKey,
      viewportLabel: capture.viewport.label,
      diffSummary,
      threshold: POSITION_TOLERANCE,
      maskIds: capture.masks.map((mask) => mask.id),
      result,
      createdAt: input.now,
    };
    comparisons.push(comparison);
    if (!baseline) {
      current = {
        ...current,
        visualBaselines: [
          ...current.visualBaselines,
          {
            id: ids.next("base"),
            applicationId: application.id,
            environmentId,
            build: capture.build,
            stateKey: capture.stateKey,
            viewportLabel: capture.viewport.label,
            artifactId,
            version: 1,
            boxes: geometry,
            createdAt: input.now,
          },
        ],
      };
    }
    if (result === "needs_clarification") {
      const box = capture.boxes.find((item) => !isMasked(capture, item)) ?? capture.boxes[0];
      if (box) {
        seen.set(`clarify|${capture.stateKey}|${capture.viewport.label}`, {
          fingerprint: `clarify|${capture.stateKey}|${capture.viewport.label}`,
          category: "needs_clarification",
          objectivity: "subjective",
          sourceRule: "baseline_diff",
          severity: "low",
          title: "Visual difference needs clarification",
          summary: diffSummary,
          whyItMatters: "A difference from the baseline is not a defect until you say the previous appearance was required.",
          expected: "Either accept the new appearance or mark the previous baseline as the requirement.",
          actual: diffSummary,
          impact: "No defect is confirmed from this difference alone.",
          region: regionOf(box),
          viewport: capture.viewport,
          stateKey: capture.stateKey,
          build: capture.build,
          captureId,
          changes: [],
          acceptance: ["You confirm whether the baseline is still required."],
          rationale: "Ask before changing the design. Do not treat the difference as a bug.",
          blocking: false,
        });
      }
    }
    for (const issue of issuesForCapture(capture, captureId, fit)) {
      const existing = current.findings.find((finding) => finding.fingerprint === issue.fingerprint && finding.applicationId === application.id);
      if (existing) {
        current = {
          ...current,
          findings: current.findings.map((finding) =>
            finding.id === existing.id
              ? { ...finding, reproducedCount: finding.reproducedCount + 1, updatedAt: input.now }
              : finding,
          ),
        };
        continue;
      }
      if (!seen.has(issue.fingerprint)) seen.set(issue.fingerprint, issue);
    }
  }
  let suggestions = 0;
  for (const issue of [...seen.values()].sort((a, b) => rank(a) - rank(b))) {
    if (issue.category === "ux_suggestion") {
      if (!current.visualPolicy.proactiveReview) continue;
      if (suggestions >= 1) continue;
      suggestions += 1;
    }
    created.push(issue);
  }
  const proposals: UxProposal[] = [];
  const findingIds: string[] = [];
  for (const issue of created) {
    const capture = current.visualCaptures.find((item) => item.id === issue.captureId);
    const built = makeFinding(ids, {
      applicationId: application.id,
      applicationName: application.name,
      environmentId: capture?.capture.environmentId || `env-${application.id}`,
      issue,
      now: input.now,
      reviewId,
      fixture: capture?.capture.fixture === true,
      screenshotId: capture?.artifactId ?? null,
    });
    findingIds.push(built.finding.id);
    proposals.push(built.proposal);
    current = {
      ...current,
      findings: [...current.findings, built.finding],
      uxProposals: [...current.uxProposals, built.proposal],
    };
    if (issue.category === "ux_suggestion") {
      current = pushEvent(
        current,
        event(ids, {
          applicationId: application.id,
          applicationName: application.name,
          type: "ux.proposed",
          summary: `Suggestion: ${issue.title}`,
          detail: issue.whyItMatters,
          at: input.now,
          fixture,
          groupId: reviewId,
        }),
      );
    }
  }
  const concept = imageConcept(input.env ?? {}, current.visualPolicy, input.imageConcept === true);
  const objectiveCount = created.filter((issue) => issue.objectivity === "objective").length;
  const suggestionCount = created.filter((issue) => issue.category === "ux_suggestion").length;
  const job: VisualReviewJob = {
    id: reviewId,
    applicationId: application.id,
    status: "completed",
    message:
      objectiveCount === 0 && suggestionCount === 0
        ? "No confirmed visual defect was found. Baseline differences are not filed as bugs."
        : `Recorded ${objectiveCount} objective issue${objectiveCount === 1 ? "" : "s"} and ${suggestionCount} suggestion${suggestionCount === 1 ? "" : "s"}.`,
    findingIds,
    comparisonIds: comparisons.map((item) => item.id),
    proposalIds: proposals.map((item) => item.id),
    previewCostCents: 0,
    usefulSuggestionRate: suggestionCount === 0 ? null : 0,
    falsePositiveRate: objectiveCount === 0 ? null : 0,
    imageConcept: concept,
    createdAt: input.now,
  };
  current = pushEvent(
    current,
    event(ids, {
      applicationId: application.id,
      applicationName: application.name,
      type: "visual.reviewed",
      summary: job.message,
      detail: comparisons.map((item) => `${item.viewportLabel}: ${item.result}`).join("; ") || "No comparison.",
      at: input.now,
      fixture,
      groupId: reviewId,
    }),
  );
  current = {
    ...current,
    visualComparisons: [...current.visualComparisons, ...comparisons],
    visualReviews: [...current.visualReviews, job],
  };
  return { state: current, job, error: null, status: 200 };
}

function deleteArtifacts(state: QaState, ids: IdSource, application: QaState["applications"][number], artifactIds: string[], now: string): QaState {
  const doomed = new Set(artifactIds);
  let next: QaState = {
    ...state,
    visualArtifacts: state.visualArtifacts.map((artifact) =>
      artifact.applicationId === application.id && doomed.has(artifact.id)
        ? { ...artifact, bytesBase64: null, deletedAt: now }
        : artifact,
    ),
    visualCaptures: state.visualCaptures.map((stored) =>
      stored.artifactId && doomed.has(stored.artifactId)
        ? {
            ...stored,
            artifactId: null,
            capture: {
              ...stored.capture,
              screenshotBase64: null,
              boxes: stored.capture.boxes.map((box) => ({ ...box, text: "[redacted]" })),
              formValues: Object.fromEntries(Object.keys(stored.capture.formValues ?? {}).map((key) => [key, "[redacted]"])),
            },
          }
        : stored,
    ),
    findings: state.findings.map((finding) => ({
      ...finding,
      evidence: finding.evidence.map((item) =>
        doomed.has(item.id)
          ? { ...item, detail: "Screenshot deleted and redacted.", kind: "note" as const, title: "Deleted screenshot" }
          : item,
      ),
    })),
  };
  next = pushEvent(
    next,
    event(ids, {
      applicationId: application.id,
      applicationName: application.name,
      type: "visual.reviewed",
      summary: "Visual artifacts deleted.",
      detail: "Stored screenshot bytes were removed and capture text was redacted.",
      at: now,
      fixture: false,
      groupId: ids.next("vrev"),
    }),
  );
  return next;
}

export function createRepairPreview(
  state: QaState,
  ids: IdSource,
  input: {
    findingId: string;
    now: string;
    changes?: LayoutChange[];
    liveScreenshot?: LiveScreenshotPreview | null;
  },
): { state: QaState; preview: RepairPreview | null; error: string | null; status: number; cached?: boolean } {
  const finding = state.findings.find((item) => item.id === input.findingId);
  if (!finding) return { state, preview: null, error: "Finding not found.", status: 404 };
  const proposal = state.uxProposals.find((item) => item.findingId === finding.id);
  const changes = input.changes ?? proposal?.changeSpec ?? [];
  const cachedPreview = findCachedRepairPreview(state, input.findingId, changes);
  if (cachedPreview) {
    return { state, preview: cachedPreview, error: null, status: 200, cached: true };
  }
  const previewContext = resolveFixPreviewContext(state, finding);
  if (!previewContext) {
    return {
      state,
      preview: null,
      error: "No page URL or viewport is stored for this finding, so a preview cannot be rendered.",
      status: 409,
    };
  }
  if (changes.length === 0) {
    return {
      state,
      preview: null,
      error: "This finding has no executable CSS changes to preview.",
      status: 409,
    };
  }
  const storedCapture = visualCaptureForPreview(state, previewContext);
  const spent = state.visualPolicy.spentCents;
  if (state.visualPolicy.previewBudgetCents - spent < PREVIEW_COST_CENTS) {
    const preview: RepairPreview = {
      id: ids.next("prev"),
      proposalId: proposal?.id ?? "none",
      findingId: finding.id,
      method: "sandbox_html",
      html: null,
      costCents: 0,
      status: "budget_exhausted",
      reason: "Preview budget is exhausted. No preview was rendered and the page was not changed.",
      sourceScreenshotId: previewContext.sourceArtifactId,
      afterScreenshotId: null,
      viewport: previewContext.viewport,
      strippedUnsafe: false,
      illustrative: true,
      createdAt: input.now,
    };
    const next = pushEvent(
      {
        ...state,
        repairPreviews: [...state.repairPreviews, preview],
      },
      event(ids, {
        applicationId: finding.applicationId,
        applicationName: finding.applicationName,
        type: "preview.ready",
        summary: "Preview unavailable: budget exhausted.",
        detail: preview.reason ?? "",
        at: input.now,
        fixture: finding.fixture,
        groupId: finding.visualReviewId ?? preview.id,
      }),
    );
    return { state: next, preview, error: null, status: 200 };
  }
  const changeFingerprint = layoutChangesFingerprint(changes);
  const live = input.liveScreenshot;
  const rendered =
    live || !storedCapture
      ? null
      : renderSandboxPreview({
          capture: storedCapture.capture,
          changes,
          sourceScreenshotId: storedCapture.artifactId,
        });
  let status: RepairPreview["status"] = "unavailable";
  let reason: string | null = null;
  if (live) {
    status = "ready";
    reason =
      "Screenshot of the same page with allow-listed CSS injected in a read-only browser context. The application was not modified.";
  } else if (rendered) {
    status = rendered.status;
    reason = rendered.reason;
  } else if (previewContext.requiresLiveRender) {
    reason =
      "A live browser preview is required for site scan findings. The browser runner did not return a screenshot, and no wireframe fallback was used.";
  } else {
    reason = "Preview unavailable.";
  }
  const cost = status === "ready" ? PREVIEW_COST_CENTS : 0;
  const afterArtifactId = live ? ids.next("art") : null;
  const preview: RepairPreview = {
    id: ids.next("prev"),
    proposalId: proposal?.id ?? "none",
    findingId: finding.id,
    method: live ? "live_screenshot" : "sandbox_html",
    html: rendered?.html ?? null,
    costCents: cost,
    status,
    reason,
    sourceScreenshotId: previewContext.sourceArtifactId,
    afterScreenshotId: afterArtifactId,
    viewport: previewContext.viewport,
    strippedUnsafe: rendered?.strippedUnsafe ?? false,
    illustrative: !live,
    changeFingerprint,
    createdAt: input.now,
  };
  let next: QaState = {
    ...state,
    visualPolicy: { ...state.visualPolicy, spentCents: state.visualPolicy.spentCents + cost },
    repairPreviews: [...state.repairPreviews, preview],
  };
  if (live && afterArtifactId) {
    next = {
      ...next,
      visualArtifacts: [
        ...next.visualArtifacts,
        {
          id: afterArtifactId,
          applicationId: finding.applicationId,
          kind: "preview",
          mediaType: "image/png",
          bytesBase64: live.afterScreenshotBase64,
          deletedAt: null,
          createdAt: input.now,
        },
      ],
    };
  }
  next = pushEvent(
    next,
    event(ids, {
      applicationId: finding.applicationId,
      applicationName: finding.applicationName,
      type: "preview.ready",
      summary: status === "ready" ? (live ? "Live before/after preview ready." : "Sandbox preview ready.") : "Preview unavailable.",
      detail:
        preview.reason ??
        (live
          ? "Read-only screenshot with injected CSS. The target page was not modified."
          : "Allowlisted layout preview. The target page was not modified."),
      at: input.now,
      fixture: finding.fixture,
      groupId: finding.visualReviewId ?? preview.id,
    }),
  );
  if (finding.visualReviewId) next = withMetrics(next, finding.visualReviewId);
  return { state: next, preview, error: null, status: 200 };
}

export function decideProposal(
  state: QaState,
  ids: IdSource,
  input: { findingId: string; decision: "approve" | "reject" | "snooze"; until?: string | null; now: string },
): { state: QaState; error: string | null; status: number } {
  const finding = state.findings.find((item) => item.id === input.findingId);
  if (!finding) return { state, error: "Finding not found.", status: 404 };
  const proposal = state.uxProposals.find((item) => item.findingId === finding.id);
  if (!proposal) return { state, error: "This finding has no proposal to approve.", status: 409 };
  const approval = input.decision === "approve" ? "approved" : input.decision === "reject" ? "rejected" : "snoozed";
  const proposalStatus = input.decision === "approve" ? "approved" : input.decision === "reject" ? "rejected" : "snoozed";
  let next: QaState = {
    ...state,
    uxProposals: state.uxProposals.map((item) =>
      item.id === proposal.id
        ? { ...item, approval, snoozedUntil: input.decision === "snooze" ? input.until ?? null : null }
        : item,
    ),
    findings: state.findings.map((item) =>
      item.id === finding.id
        ? {
            ...item,
            proposalStatus,
            snoozedUntil: input.decision === "snooze" ? input.until ?? null : item.snoozedUntil,
            updatedAt: input.now,
            history: [...item.history, { at: input.now, label: `Proposal ${approval}.`, actor: "user" }],
          }
        : item,
    ),
  };
  if (input.decision === "approve") {
    next = pushEvent(
      next,
      event(ids, {
        applicationId: finding.applicationId,
        applicationName: finding.applicationName,
        type: "proposal.approved",
        summary: `Approved: ${finding.title}`,
        detail: "Approval recorded. No code was written and nothing was deployed.",
        at: input.now,
        fixture: finding.fixture,
        groupId: finding.visualReviewId ?? proposal.id,
      }),
    );
  }
  if (finding.visualReviewId) next = withMetrics(next, finding.visualReviewId);
  return { state: next, error: null, status: 200 };
}

export function handoffPackage(
  state: QaState,
  ids: IdSource,
  input: { findingId: string; now: string; componentPaths?: string[]; authorizeComponents?: boolean },
): { state: QaState; pack: FixPackage | null; error: string | null; status: number } {
  const finding = state.findings.find((item) => item.id === input.findingId);
  if (!finding) return { state, pack: null, error: "Finding not found.", status: 404 };
  if (finding.objectivity === "subjective" && finding.proposalStatus !== "approved") {
    return {
      state,
      pack: null,
      error: "Subjective UX changes need approval before handoff. Nothing was sent.",
      status: 409,
    };
  }
  const proposal = state.uxProposals.find((item) => item.findingId === finding.id);
  const preview = [...state.repairPreviews].reverse().find((item) => item.findingId === finding.id && item.status === "ready");
  const stored = state.visualCaptures.find((item) => item.id === finding.visualCaptureId);
  const authorized = input.authorizeComponents === true;
  const pack: FixPackage = {
    findingId: finding.id,
    beforeImageRef: stored?.artifactId ?? null,
    previewId: preview?.id ?? null,
    region: finding.region ?? null,
    explanation: `${finding.summary} ${finding.whyItMatters}`,
    componentPaths: authorized ? (input.componentPaths ?? []).slice(0, 20) : null,
    componentPathsNote: authorized
      ? "Component paths were authorized for this package."
      : "Component paths were not authorized, so none were included.",
    changes: proposal?.changeSpec ?? [],
    preserved: proposal?.constraints ?? PRESERVED,
    acceptance: proposal?.acceptance ?? [],
    githubSent: false,
    message: "Package ready to copy. Nothing was sent to GitHub and no code was written.",
  };
  const next: QaState = {
    ...state,
    findings: state.findings.map((item) =>
      item.id === finding.id
        ? {
            ...item,
            proposalStatus: "handed_off",
            reportedTo: "coding-assistant-export",
            updatedAt: input.now,
            history: [...item.history, { at: input.now, label: "Fix package exported.", actor: "user" }],
          }
        : item,
    ),
  };
  return { state: finding.visualReviewId ? withMetrics(next, finding.visualReviewId) : next, pack, error: null, status: 200 };
}

function ruleFails(capture: VisualCapture, rule: string | null | undefined, selector: string | null): boolean {
  const desktopFit = new Set<string>();
  return issuesForCapture(capture, "after", desktopFit).some((issue) => {
    if (rule && issue.sourceRule !== rule && !(rule === "responsiveness" && issue.sourceRule === "overflow")) return false;
    if (selector && issue.region.selector !== selector && !issue.fingerprint.includes(selector)) return false;
    return issue.objectivity === "objective";
  });
}

export function verifyVisualFix(
  state: QaState,
  ids: IdSource,
  input: { findingId: string; now: string; after?: VisualCapture | null },
): { state: QaState; error: string | null; status: number; outcome: UxVerification["outcome"] | null } {
  const finding = state.findings.find((item) => item.id === input.findingId);
  if (!finding) return { state, error: "Finding not found.", status: 404, outcome: null };
  if (!finding.category) {
    return { state, error: null, status: 409, outcome: null };
  }
  const storedAfter = [...state.visualCaptures]
    .reverse()
    .find(
      (item) =>
        item.applicationId === finding.applicationId &&
        item.stateKey === finding.visualStateKey &&
        item.viewportLabel === finding.visualViewport &&
        item.build !== finding.deployment,
    );
  const afterRaw = input.after ?? storedAfter?.capture ?? null;
  if (!afterRaw) {
    const verification = {
      id: ids.next("uv"),
      proposalId: state.uxProposals.find((item) => item.findingId === finding.id)?.id ?? null,
      findingId: finding.id,
      reviewId: finding.visualReviewId ?? null,
      build: finding.deployment ?? "unknown",
      outcome: "unverified" as const,
      evidence: "No later capture of the same state and viewport was provided. The preview is not the test oracle, so the finding stays open.",
      functionalPass: false,
      layoutPass: false,
      createdAt: input.now,
    };
    let next: QaState = {
      ...state,
      uxVerifications: [...state.uxVerifications, verification],
      findings: state.findings.map((item) =>
        item.id === finding.id ? { ...item, proposalStatus: "unverified", updatedAt: input.now } : item,
      ),
    };
    next = pushEvent(
      next,
      event(ids, {
        applicationId: finding.applicationId,
        applicationName: finding.applicationName,
        type: "ux.verified",
        summary: "Verification unverified.",
        detail: verification.evidence,
        at: input.now,
        fixture: finding.fixture,
        groupId: finding.visualReviewId ?? verification.id,
      }),
    );
    return { state: next, error: null, status: 200, outcome: "unverified" };
  }
  const after = cleanCapture(afterRaw);
  if (!after) {
    return { state, error: "The after capture is not an authorized page state.", status: 422, outcome: null };
  }
  const before = state.visualCaptures.find((item) => item.id === finding.visualCaptureId)?.capture;
  const required = (before?.boxes ?? []).filter((box) => box.required);
  const functionalPass = required.every((box) =>
    after.boxes.some((item) => item.selector === box.selector && item.name === box.name && item.required !== false),
  );
  const layoutPass = !ruleFails(after, finding.sourceRule, finding.region?.selector ?? null);
  const outcome: UxVerification["outcome"] = layoutPass && functionalPass ? "verified" : layoutPass || functionalPass ? "partial" : "failed";
  const evidence = [
    layoutPass ? "The measured layout check passed on the after capture." : "The measured layout check still fails on the after capture.",
    functionalPass ? "Required fields from the original capture are still present." : "A required field from the original capture is missing, so behavior was not preserved.",
    "The sandbox preview was not used as the oracle.",
  ].join(" ");
  const close = outcome === "verified" && (finding.category === "visual_defect" || finding.category === "accessibility");
  const verification = {
    id: ids.next("uv"),
    proposalId: state.uxProposals.find((item) => item.findingId === finding.id)?.id ?? null,
    findingId: finding.id,
    reviewId: finding.visualReviewId ?? null,
    build: after.build,
    outcome,
    evidence,
    functionalPass,
    layoutPass,
    createdAt: input.now,
  };
  let next: QaState = {
    ...state,
    uxVerifications: [...state.uxVerifications, verification],
    findings: state.findings.map((item) =>
      item.id === finding.id
        ? {
            ...item,
            status: close ? "resolved" : item.status,
            proposalStatus: outcome === "verified" ? "verified" : outcome === "partial" ? "partial" : "unverified",
            updatedAt: input.now,
            history: [
              ...item.history,
              {
                at: input.now,
                label: close ? "Verified on a later capture and closed." : `Verification ${outcome}. The finding stays open.`,
                actor: "launchqa",
              },
            ],
          }
        : item,
    ),
  };
  if (outcome === "verified" && (finding.category === "visual_defect" || finding.category === "accessibility")) {
    const geometry = baselineBoxes(after);
    next = {
      ...next,
      visualBaselines: next.visualBaselines.map((baseline) =>
        baseline.applicationId === finding.applicationId &&
        baseline.stateKey === finding.visualStateKey &&
        baseline.viewportLabel === finding.visualViewport
          ? { ...baseline, boxes: geometry, build: after.build, version: baseline.version + 1 }
          : baseline,
      ),
    };
  }
  next = pushEvent(
    next,
    event(ids, {
      applicationId: finding.applicationId,
      applicationName: finding.applicationName,
      type: "ux.verified",
      summary: `Verification ${outcome}.`,
      detail: evidence,
      at: input.now,
      fixture: finding.fixture,
      groupId: finding.visualReviewId ?? verification.id,
    }),
  );
  return { state: next, error: null, status: 200, outcome };
}

export function noteVisualDismissal(state: QaState, findingId: string): QaState {
  const finding = state.findings.find((item) => item.id === findingId);
  if (!finding?.visualReviewId) return state;
  const next: QaState = {
    ...state,
    findings: state.findings.map((item) =>
      item.id === findingId ? { ...item, proposalStatus: "dismissed" } : item,
    ),
  };
  return withMetrics(next, finding.visualReviewId);
}

export function answerVisualCommand(
  state: QaState,
  ids: IdSource,
  input: { text: string; applicationId: string | null; now: string; env?: VisualEnv },
): { state: QaState; message: string; status: "answered" | "needs_input" } | null {
  const command = visualCommand(input.text);
  if (!command) return null;
  const applicationId = input.applicationId ?? (state.applications.length === 1 ? state.applications[0]!.id : null);
  if (!applicationId) {
    return {
      state,
      status: "needs_input",
      message: "Tell me which application to review. I did not run a visual check.",
    };
  }
  const captures = state.visualCaptures
    .filter((item) => item.applicationId === applicationId)
    .filter((item) => (command === "mobile" ? item.viewportLabel === "mobile" : true))
    .filter((item) => (command === "signup" ? item.stateKey === "signup" || state.visualCaptures.length === 1 : true))
    .map((item) => item.capture);
  if (captures.length === 0) {
    return {
      state,
      status: "answered",
      message:
        command === "mobile"
          ? "No authorized mobile capture is stored, so I can't check this on mobile. I did not invent a screenshot."
          : "No authorized page capture is stored, so I can't review the layout. I did not invent a screenshot.",
    };
  }
  if (command === "layout") {
    const suggestion = state.findings.find(
      (finding) => finding.applicationId === applicationId && finding.category === "ux_suggestion" && finding.status !== "dismissed",
    );
    if (!suggestion) {
      const reviewed = reviewVisual(state, ids, { applicationId, captures, now: input.now, env: input.env });
      const created = reviewed.state.findings.find(
        (finding) => finding.applicationId === applicationId && finding.category === "ux_suggestion",
      );
      if (!reviewed.job || !created) {
        return {
          state: reviewed.state,
          status: "answered",
          message: reviewed.job?.message ?? reviewed.error ?? "No suggestion was recorded.",
        };
      }
      const preview = createRepairPreview(reviewed.state, ids, { findingId: created.id, now: input.now });
      return {
        state: preview.state,
        status: "answered",
        message: `${created.title} This is a suggestion, not a measured defect. ${preview.preview?.reason ?? "A sandbox preview was rendered from the measured layout. The page was not changed."}`,
      };
    }
    const preview = createRepairPreview(state, ids, { findingId: suggestion.id, now: input.now });
    return {
      state: preview.state,
      status: "answered",
      message: `${suggestion.title} This is a suggestion, not a measured defect. ${preview.preview?.status === "ready" ? "The sandbox preview is an executable layout sketch, not a photograph, and the page was not changed." : preview.preview?.reason ?? "Preview unavailable."}`,
    };
  }
  const reviewed = reviewVisual(state, ids, { applicationId, captures, now: input.now, env: input.env });
  const open = reviewed.state.findings.filter(
    (finding) => finding.applicationId === applicationId && finding.status !== "resolved" && finding.status !== "dismissed",
  );
  const objective = open.filter((finding) => finding.objectivity === "objective" && finding.verification === "confirmed");
  const suggestions = open.filter((finding) => finding.category === "ux_suggestion");
  const suggestionText = suggestions.length
    ? ` Suggestion: ${suggestions.map((item) => item.title).join("; ")}. That is not a measured defect.`
    : "";
  return {
    state: reviewed.state,
    status: "answered",
    message: objective.length
      ? `Objective: ${objective.map((item) => item.title).join("; ")}.${suggestionText}`
      : `${reviewed.job?.message ?? reviewed.error ?? "Review failed."}${suggestionText}`,
  };
}

export function latestVisualEvents(events: ActivityEvent[]): ActivityEvent[] {
  const seen = new Set<string>();
  const selected: ActivityEvent[] = [];
  for (const item of events) {
    const key = item.groupId ?? item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(item);
  }
  return selected;
}
