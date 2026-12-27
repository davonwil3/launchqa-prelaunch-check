import type { PublicPageCapture } from "../../contracts/src/scan";
import { isNonVisualScanFinding } from "./finding-screenshot-policy";
import {
  decodeScanScreenshotDataUrl,
  ScanScreenshotDeduper,
  type PendingScanShot,
} from "./scan-screenshot-media";
import type { ScanProblem } from "./site-scan";

export function captureScreenshotDataUrl(capture: PublicPageCapture | undefined): string | null {
  if (!capture?.screenshotBase64) return null;
  const raw = capture.screenshotBase64.replace(/\s/g, "");
  if (!raw || raw.length > 700_000) return null;
  return `data:image/jpeg;base64,${raw}`;
}

function captureCacheKey(capture: PublicPageCapture): string {
  return `${capture.url}|${capture.finalUrl ?? ""}|${capture.viewport.label}`;
}

function viewportPhrase(viewport: { label: string; width: number; height: number }): string {
  if (viewport.label === "mobile") return "Chromium emulating an iPhone 13";
  return `Desktop (${viewport.width}×${viewport.height})`;
}

function captureForProblem(problem: ScanProblem, captures: PublicPageCapture[]): PublicPageCapture | undefined {
  if (problem.viewport) {
    const exact = captures.find((capture) => viewportPhrase(capture.viewport) === problem.viewport);
    if (exact) return exact;
  }
  return captures.find((capture) => capture.viewport.label === "desktop") ?? captures[0];
}

export type AttachScanScreenshotsResult = {
  problems: ScanProblem[];
  shots: PendingScanShot[];
};

/** Assigns shared lqshot page refs (one stored image per page capture, all findings on that page). */
export function attachScanFindingScreenshots(
  problems: ScanProblem[],
  captures: PublicPageCapture[],
  options?: { scanId?: string },
): AttachScanScreenshotsResult {
  const scanId = options?.scanId ?? "pending";
  const deduper = new ScanScreenshotDeduper();
  const pageShotCache = new Map<string, string | null>();

  const refForDataUrl = (dataUrl: string | null): string | null => {
    if (!dataUrl) return null;
    const bytes = decodeScanScreenshotDataUrl(dataUrl);
    if (!bytes) return null;
    return deduper.refForBytes(scanId, bytes);
  };

  const pageShot = (capture: PublicPageCapture | undefined): string | null => {
    if (!capture) return null;
    const key = captureCacheKey(capture);
    if (!pageShotCache.has(key)) {
      pageShotCache.set(key, refForDataUrl(captureScreenshotDataUrl(capture)));
    }
    return pageShotCache.get(key) ?? null;
  };

  const desktopFallback = captures.find((item) => item.viewport.label === "desktop");

  const mapped = problems.map((problem) => {
    const capture = captureForProblem(problem, captures);
    const existingRef = problem.screenshot
      ? deduper.normalizeRef(scanId, problem.screenshot)
      : null;
    const screenshot =
      existingRef ??
      pageShot(capture) ??
      (capture !== desktopFallback ? pageShot(desktopFallback) : null);
    const nonVisual = isNonVisualScanFinding(problem);
    const next = {
      ...problem,
      screenshot,
      highlightBox: nonVisual ? null : problem.highlightBox,
    };
    return next.screenshot === problem.screenshot && next.highlightBox === problem.highlightBox
      ? problem
      : next;
  });

  return { problems: mapped, shots: deduper.pendingShots() };
}