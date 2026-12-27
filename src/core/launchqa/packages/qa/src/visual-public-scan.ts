import { normalizeSelectorPattern } from "./fingerprint";
import {
  boxArea,
  boxContains,
  boxIsEffectivelyHidden,
  boxesAreAncestorPair,
  hasVisibleText,
  isDecorativeOverlapLayer,
  isScrollContainerClip,
  isStructuralSurface,
  shouldIgnoreClippedBox,
  shouldIgnoreContrastBox,
  shouldIgnoreUnsettledOrHiddenMenuControl,
} from "./visual-layout-heuristics";
import type { PageLayoutMetrics } from "./page-layout-metrics";
import { documentHasHorizontalOverflow, estimatePageLayoutMetrics, resolvePageLayoutMetrics } from "./page-layout-metrics";
import type { VisualBox, VisualCapture, VisualViewport } from "./state";
import type { ScanVisualIssue } from "./visual";
import { contrastRatio, contrastTarget } from "./visual";

const MIN_VISIBLE_AREA_PX = 64;
const MIN_OVERFLOW_PAST_PX = 4;

export function visibleViewportArea(box: VisualBox, viewport: VisualViewport): number {
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, viewport.width);
  const bottom = Math.min(box.y + box.height, viewport.height);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

export function horizontalOverflowPastViewport(box: VisualBox, viewport: VisualViewport): number {
  const pastRight = box.x + box.width - viewport.width;
  const pastLeft = -box.x;
  return Math.max(pastRight, pastLeft, 0);
}

export function shouldIgnorePublicOverflowBox(box: VisualBox, viewport: VisualViewport): boolean {
  if (boxIsEffectivelyHidden(box)) return true;
  if (isScrollContainerClip(box)) return true;
  if (isStructuralSurface(box)) return true;
  if (visibleViewportArea(box, viewport) < MIN_VISIBLE_AREA_PX) return true;
  const past = horizontalOverflowPastViewport(box, viewport);
  if (past < MIN_OVERFLOW_PAST_PX) return true;
  const pos = (box.position ?? "").toLowerCase();
  if ((pos === "absolute" || pos === "fixed" || pos === "sticky") && box.x + box.width < 8) return true;
  if ((pos === "absolute" || pos === "fixed") && box.x > viewport.width) return true;
  const transform = (box.transform ?? "").toLowerCase();
  if (transform.includes("matrix") || transform.includes("translate")) {
    if (box.x < -80 || box.x > viewport.width + 40) return true;
  }
  return false;
}

export function boxIsOverlapParticipant(box: VisualBox, viewport: VisualViewport): boolean {
  if (visibleViewportArea(box, viewport) < MIN_VISIBLE_AREA_PX) return false;
  const control =
    box.interactive === true ||
    box.role === "button" ||
    box.role === "link" ||
    box.role === "textbox";
  return control || hasVisibleText(box);
}

function boxIsInteractiveControl(box: VisualBox): boolean {
  return box.interactive === true || box.role === "button" || box.role === "link" || box.role === "textbox";
}

export function shouldIgnorePublicOverlapPair(a: VisualBox, b: VisualBox): boolean {
  if (boxIsEffectivelyHidden(a) || boxIsEffectivelyHidden(b)) return true;
  if (shouldIgnoreUnsettledOrHiddenMenuControl(a) || shouldIgnoreUnsettledOrHiddenMenuControl(b)) return true;
  if (boxesAreAncestorPair(a, b)) return true;
  if (isDecorativeOverlapLayer(a) || isDecorativeOverlapLayer(b)) return true;
  const aControl = boxIsInteractiveControl(a);
  const bControl = boxIsInteractiveControl(b);
  if (!aControl && !bControl) return true;
  const areaA = boxArea(a);
  const areaB = boxArea(b);
  const [larger, smaller] = areaA >= areaB ? [a, b] : [b, a];
  const smallerArea = boxArea(smaller);
  const largerArea = boxArea(larger);
  if (smallerArea < 16) return true;
  if (smallerArea < largerArea * 0.95 && boxContains(larger, smaller)) return true;
  if (smallerArea >= largerArea * 0.95 && boxContains(a, b) && boxContains(b, a) && aControl && bControl) {
    return true;
  }
  return false;
}

export function shouldIgnorePublicClippedBox(box: VisualBox, viewport: VisualViewport): boolean {
  if (shouldIgnoreClippedBox(box)) return true;
  if (visibleViewportArea(box, viewport) < MIN_VISIBLE_AREA_PX) return true;
  if (!box.interactive && !hasVisibleText(box)) return true;
  const ox = (box.overflowX ?? "").toLowerCase();
  const oy = (box.overflowY ?? "").toLowerCase();
  const hiddenY = oy === "hidden" || oy === "clip";
  const hiddenX = ox === "hidden" || ox === "clip";
  if (box.clipped && hiddenY && !hiddenX && !box.interactive) return true;
  return false;
}

export function layoutMetricsForCapture(capture: VisualCapture): PageLayoutMetrics {
  const viewport = capture.viewport.width;
  const fallback = estimatePageLayoutMetrics({
    viewportWidth: viewport,
    boxes: capture.boxes,
  });
  const resolved = resolvePageLayoutMetrics(capture.layoutMetrics ?? null, fallback);
  if (capture.layoutMetrics) {
    return {
      ...resolved,
      viewportInnerWidth: viewport,
      documentClientWidth: viewport,
    };
  }
  const maxRight = capture.boxes.reduce((max, box) => Math.max(max, box.x + box.width), 0);
  return {
    ...resolved,
    viewportInnerWidth: viewport,
    documentClientWidth: viewport,
    documentScrollWidth: Math.max(resolved.documentScrollWidth, maxRight, viewport),
  };
}

function overflowIssueForBox(input: {
  box: VisualBox;
  capture: VisualCapture;
  responsive: boolean;
}): ScanVisualIssue {
  const { box, capture, responsive } = input;
  const vp = capture.viewport;
  const past = Math.round(horizontalOverflowPastViewport(box, vp));
  return {
    sourceRule: responsive ? "responsiveness" : "overflow",
    severity: "high",
    description: responsive
      ? `${box.selector} fits the desktop viewport but the page scrolls horizontally on ${vp.width}px-wide mobile (widest measured overflow ${past}px).`
      : `${box.selector} is the widest measured overflow on a page that scrolls horizontally (${past}px past the ${vp.width}px viewport).`,
    viewportLabel: vp.label,
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    selector: box.selector,
  };
}

export function publicScanOverflowIssues(
  capture: VisualCapture,
  desktopDocumentFits: boolean,
): ScanVisualIssue[] {
  const metrics = layoutMetricsForCapture(capture);
  if (!documentHasHorizontalOverflow(metrics)) return [];
  let best: VisualBox | null = null;
  let bestPast = 0;
  for (const box of capture.boxes) {
    if (shouldIgnorePublicOverflowBox(box, capture.viewport)) continue;
    const past = horizontalOverflowPastViewport(box, capture.viewport);
    if (past > bestPast) {
      bestPast = past;
      best = box;
    }
  }
  if (!best || bestPast < MIN_OVERFLOW_PAST_PX) return [];
  const responsive = capture.viewport.label === "mobile" && desktopDocumentFits;
  return [overflowIssueForBox({ box: best, capture, responsive })];
}

export function publicScanContrastIssues(capture: VisualCapture): ScanVisualIssue[] {
  const issues: ScanVisualIssue[] = [];
  for (const box of capture.boxes) {
    if (shouldIgnoreContrastBox(box)) continue;
    if (typeof box.fontSize === "number" && box.fontSize > 0 && box.fontSize < 9) continue;
    const fgOk = (box as { foregroundMeasurable?: boolean }).foregroundMeasurable !== false;
    const bgOk = (box as { backgroundMeasurable?: boolean }).backgroundMeasurable !== false;
    if (!fgOk || !bgOk) continue;
    const ratio = contrastRatio(box.color, box.background);
    if (ratio == null || ratio >= contrastTarget(box)) continue;
    if (ratio <= 1.05 && box.color?.toLowerCase() === "#ffffff" && box.background?.toLowerCase() === "#ffffff") continue;
    const accessibleName = (box.name?.trim() || box.text?.trim() || "").slice(0, 200) || null;
    issues.push({
      sourceRule: "contrast",
      severity: "high",
      description: `Measured contrast for ${box.selector} is ${ratio.toFixed(2)}:1. The threshold used here is ${contrastTarget(box)}:1.`,
      viewportLabel: capture.viewport.label,
      viewportWidth: capture.viewport.width,
      viewportHeight: capture.viewport.height,
      selector: box.selector,
      accessibleName,
      accessibleRole: box.role,
      foreground: box.color ?? null,
      background: box.background ?? null,
      measuredRatio: ratio,
      minimumRatio: contrastTarget(box),
    });
  }
  return issues;
}

export function publicScanClippingIssues(capture: VisualCapture): ScanVisualIssue[] {
  const issues: ScanVisualIssue[] = [];
  for (const box of capture.boxes) {
    if (!box.clipped || shouldIgnorePublicClippedBox(box, capture.viewport)) continue;
    issues.push({
      sourceRule: "clipping",
      severity: "high",
      description: `${box.selector} is marked clipped. The measured content is larger than the visible box.`,
      viewportLabel: capture.viewport.label,
      viewportWidth: capture.viewport.width,
      viewportHeight: capture.viewport.height,
      selector: box.selector,
    });
  }
  return issues;
}

function boxInConsentBanner(box: VisualBox): boolean {
  return (box as { inConsentBanner?: boolean }).inConsentBanner === true;
}

export function publicScanOverlapIssues(capture: VisualCapture): ScanVisualIssue[] {
  const visible = capture.boxes.filter((box) => !boxIsEffectivelyHidden(box));
  const issues: ScanVisualIssue[] = [];
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i]!;
      const b = visible[j]!;
      if (boxInConsentBanner(a) || boxInConsentBanner(b)) continue;
      if (a.visibleAtCenter === false || b.visibleAtCenter === false) continue;
      if (shouldIgnorePublicOverlapPair(a, b)) continue;
      if (!boxIsOverlapParticipant(a, capture.viewport) || !boxIsOverlapParticipant(b, capture.viewport)) {
        continue;
      }
      if (!boxIsInteractiveControl(a) && !boxIsInteractiveControl(b)) continue;
      const overlap = intersectionRatio(a, b);
      if (overlap <= 0.45) continue;
      const label = (a.name?.trim() || a.text?.trim() || "").slice(0, 120) || null;
      issues.push({
        sourceRule: "overlap",
        severity: "medium",
        description: label
          ? `The “${label}” control is partly covered by another layer on this screen.`
          : "An interactive control is partly covered by another layer on this screen.",
        viewportLabel: capture.viewport.label,
        viewportWidth: capture.viewport.width,
        viewportHeight: capture.viewport.height,
        selector: a.selector,
        accessibleName: label,
        accessibleRole: a.role ?? null,
      });
    }
  }
  return issues;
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

/** One grouped note when a consent banner obscures underlying controls (not counted as many overlaps). */
export function publicScanCookieBannerCoverIssue(capture: VisualCapture): ScanVisualIssue | null {
  const hasBanner = capture.boxes.some((box) => box.inConsentBanner);
  if (!hasBanner) return null;
  const obscured = capture.boxes.filter(
    (box) =>
      !box.inConsentBanner &&
      box.visibleAtCenter === false &&
      box.interactive === true &&
      visibleViewportArea(box, capture.viewport) >= MIN_VISIBLE_AREA_PX,
  );
  if (obscured.length === 0) return null;
  return {
    sourceRule: "overlap",
    severity: "low",
    description:
      "A cookie or consent banner covers underlying page content on first load (dismissible banner over main content).",
    viewportLabel: capture.viewport.label,
    viewportWidth: capture.viewport.width,
    viewportHeight: capture.viewport.height,
    selector: obscured[0]!.selector,
    accessibleName: obscured[0]!.name ?? obscured[0]!.text ?? null,
    accessibleRole: obscured[0]!.role ?? null,
  };
}

export function collapseRepeatedVisualIssues(issues: ScanVisualIssue[]): ScanVisualIssue[] {
  const groups = new Map<string, { issue: ScanVisualIssue; count: number }>();
  for (const issue of issues) {
    const pattern = normalizeSelectorPattern(issue.selector);
    const messageKey = issue.description.replace(/nth-of-type\(\d+\)/g, "nth-of-type(*)");
    const key = `${issue.sourceRule}|${issue.viewportLabel}|${pattern}|${messageKey}`;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { issue, count: 1 });
      continue;
    }
    existing.count += 1;
  }
  return [...groups.values()].map(({ issue, count }) => {
    if (count <= 1) return issue;
    return {
      ...issue,
      description: `${issue.description} (same pattern on ${count} elements)`,
    };
  });
}