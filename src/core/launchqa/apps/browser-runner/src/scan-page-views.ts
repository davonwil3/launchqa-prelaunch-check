import type { CDPSession, Page } from "playwright";
import type { CaptureElementCrop, PublicPageCapture } from "../../../packages/contracts/src/scan";
import { looksLikeCssSelector } from "../../../packages/qa/src/finding-element-label";
import {
  isNonVisualScanFinding,
  scanFindingUsesElementHighlight,
} from "../../../packages/qa/src/finding-screenshot-policy";
import { problemsFromCaptures, type ScanProblem } from "../../../packages/qa/src/site-scan";
import { mobileScanDeviceProfile } from "./capture-common";

const MAX_CROPS_PER_VIEW = 14;
const CROP_BUDGET_MS = 4_000;
const CROP_PADDING = 24;
const CROP_MIN = { width: 320, height: 140 };

export async function settleWithin<T>(run: Promise<T>, capMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(50, capMs));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function findingsFromViews(pageUrl: string, captures: PublicPageCapture[]): ScanProblem[] {
  return problemsFromCaptures({ pages: [pageUrl], captures, brokenLinks: [] })[0]?.problems ?? [];
}

/** Findings worth a second load: critical and high ones that a reload can confirm. */
export function findingsToRecheck(pageUrl: string, captures: PublicPageCapture[]): ScanProblem[] {
  return findingsFromViews(pageUrl, captures).filter(
    (problem) => (problem.severity === "critical" || problem.severity === "high") && problem.kind !== "secret",
  );
}

/** Switches the already loaded page to the phone's size, touch and user agent, without navigating. */
export async function emulatePhone(page: Page, size: { width: number; height: number }): Promise<CDPSession> {
  const profile = mobileScanDeviceProfile();
  const session = await page.context().newCDPSession(page);
  await page.evaluate("window.scrollTo(0, 0)");
  await session.send("Emulation.setDeviceMetricsOverride", {
    ...size,
    screenWidth: size.width,
    screenHeight: size.height,
    deviceScaleFactor: profile.deviceScaleFactor ?? 3,
    mobile: true,
  });
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await session.send("Emulation.setUserAgentOverride", { userAgent: profile.userAgent ?? "" });
  // Lets media queries, resize handlers and lazy layout run before anything is measured.
  await page.evaluate(
    "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 400))))",
  );
  return session;
}

const LOCATE_SCRIPT = `((input) => {
  var selector = input.selector;
  var box = input.box;
  try {
    var parsed = JSON.parse(selector);
    if (Array.isArray(parsed)) selector = String(parsed[0]);
  } catch (error) {}
  var matches;
  try { matches = Array.prototype.slice.call(document.querySelectorAll(selector), 0, 200); } catch (error) { return null; }
  var element = box
    ? matches.find((item) => {
        var rect = item.getBoundingClientRect();
        return Math.abs(rect.width - box.width) < 2 && Math.abs(rect.height - box.height) < 2;
      }) || matches[0]
    : matches[0];
  if (!element) return null;
  element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  var rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewWidth: innerWidth, viewHeight: innerHeight };
})`;

type Located = { x: number; y: number; width: number; height: number; viewWidth: number; viewHeight: number };

function span(start: number, size: number, min: number, limit: number): { from: number; length: number } | null {
  if (start >= limit || start + size <= 0) return null;
  const length = Math.min(limit, Math.max(min, size + CROP_PADDING * 2));
  const from = Math.max(0, Math.min(limit - length, start + size / 2 - length / 2));
  return { from, length };
}

/** One small screenshot per element named by a finding, taken from the page as it is loaded now. */
export async function cropFindingElements(
  page: Page,
  problems: ScanProblem[],
  budgetMs: number,
): Promise<CaptureElementCrop[]> {
  const endsAt = Date.now() + Math.min(CROP_BUDGET_MS, budgetMs);
  const crops: CaptureElementCrop[] = [];
  const seen = new Set<string>();
  for (const problem of problems) {
    if (!scanFindingUsesElementHighlight(problem)) continue;
    const element = problem.element;
    if (!element || seen.has(element)) continue;
    if (crops.length >= MAX_CROPS_PER_VIEW || Date.now() >= endsAt) break;
    seen.add(element);
    const located = await settleWithin(
      page.evaluate(
        `${LOCATE_SCRIPT}(${JSON.stringify({ selector: element, box: problem.highlightBox ?? null })})`,
      ) as Promise<Located | null>,
      endsAt - Date.now(),
    );
    if (!located) continue;
    const across = span(located.x, located.width, CROP_MIN.width, located.viewWidth);
    const down = span(located.y, located.height, CROP_MIN.height, located.viewHeight);
    if (!across || !down) continue;
    const shot = await settleWithin(
      page.screenshot({
        type: "jpeg",
        quality: 55,
        scale: "css",
        animations: "disabled",
        caret: "hide",
        clip: { x: across.from, y: down.from, width: across.length, height: down.length },
        timeout: Math.max(500, endsAt - Date.now()),
      }),
      endsAt - Date.now(),
    );
    if (shot) crops.push({ element, screenshotBase64: shot.toString("base64") });
  }
  await settleWithin(page.evaluate("window.scrollTo(0, 0)"), 500);
  return crops;
}

const LINK_HIGHLIGHT_SCRIPT = `((href) => {
  var links = document.querySelectorAll("a[href]");
  for (var i = 0; i < links.length; i += 1) {
    var el = links[i];
    try {
      var abs = new URL(el.getAttribute("href") || "", location.href).href;
      if (abs !== href && !abs.endsWith(href) && href.indexOf(abs) !== 0) continue;
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    } catch (error) {}
  }
  return null;
})`;

type MeasuredBox = { x: number; y: number; width: number; height: number };

/** Measures bounding boxes for findings whose elements are not in the sampled box list. */
export async function measureElementHighlightBoxes(
  page: Page,
  problems: ScanProblem[],
  budgetMs: number,
): Promise<NonNullable<PublicPageCapture["elementHighlightBoxes"]>> {
  const endsAt = Date.now() + Math.min(4_000, budgetMs);
  const out: NonNullable<PublicPageCapture["elementHighlightBoxes"]> = [];
  const seen = new Set<string>();
  for (const problem of problems) {
    if (isNonVisualScanFinding(problem)) continue;
    const element = problem.element?.trim();
    if (!element || seen.has(element)) continue;
    seen.add(element);
    if (out.length >= 24 || Date.now() >= endsAt) break;
    let located: MeasuredBox | null = null;
    if (problem.kind === "link" || (!looksLikeCssSelector(element) && element.startsWith("http"))) {
      located = await settleWithin(
        page.evaluate(`${LINK_HIGHLIGHT_SCRIPT}(${JSON.stringify(element)})`) as Promise<MeasuredBox | null>,
        endsAt - Date.now(),
      );
    } else if (looksLikeCssSelector(element) || problem.kind === "contrast" || problem.kind === "layout") {
      located = await settleWithin(
        page.evaluate(
          `${LOCATE_SCRIPT}(${JSON.stringify({ selector: element, box: problem.highlightBox ?? null })})`,
        ) as Promise<MeasuredBox | null>,
        endsAt - Date.now(),
      );
      if (located) {
        located = {
          x: located.x,
          y: located.y,
          width: located.width,
          height: located.height,
        };
      }
    }
    if (!located || located.width < 1 || located.height < 1) continue;
    out.push({
      element,
      x: located.x,
      y: located.y,
      width: located.width,
      height: located.height,
    });
  }
  return out;
}
