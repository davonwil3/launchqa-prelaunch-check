import { parseDsl, type Dsl, type DslStep } from "../../contracts/src/index";
import { plainElementLabel, plainScanDescription } from "./finding-element-label";
import { applyStoredPresentationToFinding } from "./finding-stored-presentation";
import { isLocalDeviceFinding } from "./local-device-findings";
import { isPublicSiteScanFinding, expectedForScanProblem } from "./public-scan-findings";
import { isWatchAppMapFinding, watchKindAsScanKind } from "./watch-finding-presentation";
import { highlightRegionFromBox, type ScreenshotHighlightRegion } from "./screenshot-highlight";
import type { FindingRecord, PublicScanProblemRecord, Severity } from "./state";

export type HighlightBox = { x: number; y: number; width: number; height: number };

export type ScanTicketInput = {
  kind: PublicScanProblemRecord["kind"];
  pageUrl: string;
  pageTitle: string;
  description: string;
  viewport: string | null;
  element: string | null;
  severity: Severity;
  ruleId?: string | null;
  localDevice?: boolean;
  elementAccessibleName?: string | null;
  elementRole?: string | null;
};

export type FindingTicketFields = {
  title: string;
  reproSteps: string[];
  expected: string;
  actual: string;
  impact: string;
};

function pageLabel(pageTitle: string, pageUrl: string): string {
  const title = pageTitle.trim();
  if (title && title !== pageUrl) return title;
  try {
    const path = new URL(pageUrl).pathname;
    return path === "/" ? "the home page" : path;
  } catch {
    return "the page";
  }
}

function parseViewportPhrase(viewport: string | null): { label: string; width: number; height: number } | null {
  if (!viewport) return null;
  const match = viewport.match(/(Desktop|Mobile)\s*\((\d+)×(\d+)\)/i);
  if (!match) return null;
  return {
    label: match[1]!.toLowerCase() === "mobile" ? "phone" : "desktop",
    width: Number(match[2]),
    height: Number(match[3]),
  };
}

function primaryViewportPhrase(viewport: string | null): string {
  const parsed = parseViewportPhrase(viewport);
  if (parsed) return `${parsed.label} (${parsed.width}×${parsed.height})`;
  if (viewport?.includes("Mobile")) return "phone (390×844)";
  if (viewport?.includes("Desktop")) return "desktop (1440×900)";
  return "desktop";
}

function parseLinkDescription(description: string): { label: string; url: string; status: number } | null {
  const match = description.match(/^(.+?) points to (.+?), which returned (\d+)\.$/);
  if (!match) return null;
  const status = Number(match[3]);
  if (!Number.isFinite(status)) return null;
  return { label: match[1]!.trim(), url: match[2]!.trim(), status };
}

function consoleErrorText(description: string): string {
  const prefix = "The browser console reported an error: ";
  return description.startsWith(prefix) ? description.slice(prefix.length) : description;
}

function secretMaskedValue(element: string | null, description: string): string {
  if (element?.trim()) return element.trim();
  const match = description.match(/\(([^)]+)\)/);
  return match?.[1]?.trim() || "a masked secret value";
}

export function ticketTitleForScan(input: ScanTicketInput): string {
  if (input.kind === "link") {
    const link = parseLinkDescription(input.description);
    if (link) {
      if (link.status === 404) return `${link.label} link goes to a missing page (404)`;
      return `${link.label} link returns HTTP ${link.status}`;
    }
  }
  if (input.kind === "console") {
    return "Page logs a JavaScript error";
  }
  if (input.kind === "request") {
    return "Page fails to load a required resource";
  }
  if (input.kind === "contrast") {
    const vp = primaryViewportPhrase(input.viewport);
    return vp.startsWith("phone")
      ? "Text is hard to read on the phone view"
      : "Text is hard to read on this screen";
  }
  if (input.kind === "layout") {
    const vp = primaryViewportPhrase(input.viewport);
    return vp.startsWith("phone") ? "Layout problem on the phone view" : "Layout problem on this screen";
  }
  if (input.kind === "secret") {
    return "Exposed secret in page content";
  }
  if (input.kind === "launch") {
    return input.description.length > 120 ? `${input.description.slice(0, 117)}...` : input.description;
  }
  return input.description.length > 120 ? `${input.description.slice(0, 117)}...` : input.description;
}

export function impactForScanKind(input: ScanTicketInput): string {
  const severe = input.severity === "critical" || input.severity === "high";
  switch (input.kind) {
    case "link":
      return severe
        ? "Visitors who click this link reach an error page. Blocks a key task."
        : "Visitors who click this link reach an error page.";
    case "layout":
      return severe
        ? "Content may be clipped or misaligned so people miss important actions. Blocks a key task."
        : "Content may be clipped or misaligned so people miss important actions.";
    case "contrast":
      return "Text may be hard to read for many visitors, especially on phones or bright screens.";
    case "console":
      return severe
        ? "JavaScript errors often break checkout, forms, or navigation. Blocks a key task."
        : "JavaScript errors often break parts of the page even when it looks fine.";
    case "request":
      return severe
        ? "Missing assets can break layout, fonts, or API calls. Blocks a key task."
        : "Missing assets can break layout, fonts, or API calls.";
    case "secret":
      return "Anyone who views the page could abuse the exposed credential.";
    case "launch":
      return "Launch basics affect SEO, link previews, and whether visitors trust the URL.";
    default:
      return "This problem can hurt trust and conversion on the site.";
  }
}

function localSuffix(localDevice?: boolean): string {
  return localDevice ? " on this computer" : "";
}

/** One trailing period, even when the source text already ends with punctuation. */
function asSentence(text: string): string {
  const trimmed = text.trim().replace(/\.+$/, "");
  return trimmed ? `${trimmed}.` : "";
}

export function buildScanFindingTicket(input: ScanTicketInput): FindingTicketFields {
  const where = pageLabel(input.pageTitle, input.pageUrl);
  const viewport = primaryViewportPhrase(input.viewport);
  const suffix = localSuffix(input.localDevice);
  const plainDescription = plainScanDescription({
    kind: input.kind,
    description: input.description,
    selector: input.element,
    accessibleName: input.elementAccessibleName,
    role: input.elementRole,
  });
  const title = ticketTitleForScan({ ...input, description: plainDescription });
  const impact = impactForScanKind(input);
  const expected = expectedForScanProblem(input.kind, input.ruleId);
  let actual = plainDescription;
  let reproSteps: string[] = [];

  switch (input.kind) {
    case "link": {
      const link = parseLinkDescription(input.description);
      if (link) {
        actual = `It opens ${link.url}, which returns ${link.status}.`;
        reproSteps = [
          `Open ${where}${suffix} (desktop).`,
          `Find the link "${link.label}".`,
          "Click it.",
          `The linked page ${link.url} returns ${link.status}.`,
        ];
      } else {
        reproSteps = [`Open ${input.pageUrl}${suffix}.`, "Find the broken link.", "Click it and note the error."];
      }
      break;
    }
    case "layout":
    case "contrast": {
      const elementLine = plainElementLabel({
        selector: input.element,
        accessibleName: input.elementAccessibleName,
        role: input.elementRole,
      });
      const problem =
        input.kind === "contrast" ? "text contrast is too low" : plainDescription.toLowerCase();
      reproSteps = [
        `Open ${input.pageUrl}${suffix}.`,
        `Set the window to ${viewport}.`,
        `Look at ${elementLine}.`,
        asSentence(`See ${problem}`),
      ];
      actual = plainDescription;
      break;
    }
    case "console": {
      const error = consoleErrorText(input.description);
      reproSteps = [
        `Open ${where}${suffix}.`,
        "Open the browser console.",
        "Reload the page.",
        `See "${error}".`,
      ];
      actual = `The console shows "${error}".`;
      break;
    }
    case "request": {
      const target = input.element?.trim() || "a request";
      reproSteps = [
        `Open ${where}${suffix}.`,
        "Open the network tab.",
        "Reload the page.",
        asSentence(`See ${input.description}`),
      ];
      actual = input.description;
      if (input.element) actual = `${input.description}`;
      break;
    }
    case "secret": {
      const masked = secretMaskedValue(input.element, input.description);
      reproSteps = [
        `Open ${where}${suffix}.`,
        "View the page source or loaded scripts.",
        `Find ${masked}.`,
      ];
      actual = `A masked secret (${masked}) appears in page content.`;
      break;
    }
    case "launch":
    default: {
      reproSteps = [
        `Open ${input.pageUrl}${suffix}.`,
        input.viewport ? `Check at ${viewport}.` : "Review the page.",
        asSentence(`See ${input.description}`),
      ];
      actual = input.description;
      break;
    }
  }

  return { title, reproSteps, expected, actual, impact };
}

function plainStepLabel(step: DslStep): string {
  if (step.op === "navigate") {
    const path = step.path === "/" ? "the home page" : step.path;
    return `Open ${path}`;
  }
  if (step.op === "click") {
    const target =
      step.locator.label ??
      step.locator.name ??
      step.locator.testId ??
      step.locator.role ??
      "the control";
    return `Click ${target}`;
  }
  if (step.op === "fill") {
    const target = step.locator.label ?? step.locator.name ?? step.locator.testId ?? "the field";
    return `Enter text in ${target}`;
  }
  if (step.op === "assertVisible") {
    const target = step.locator.label ?? step.locator.name ?? step.locator.testId ?? "the element";
    return `Confirm ${target} is visible`;
  }
  if (step.op === "assertText") {
    const target = step.locator.label ?? step.locator.name ?? step.locator.testId ?? "the element";
    return `Confirm ${target} shows ${JSON.stringify(step.text)}`;
  }
  if (step.op === "assertUrl") return `Confirm the URL path is ${step.path}`;
  if (step.op === "screenshot") return "Capture a screenshot";
  if (step.op === "waitFor") return "Wait for the page to settle";
  if (step.op === "waitForLoginOutcome") return "Wait for sign-in to finish or show an error";
  if (step.op === "fillStable") return "Fill the field and confirm the value stuck";
  return "Continue";
}

export function reproStepsFromDsl(dsl: Dsl): string[] {
  return dsl.steps
    .filter((step) => step.op !== "screenshot" && step.op !== "waitFor" && step.op !== "waitForLoginOutcome")
    .map((step) => plainStepLabel(step));
}

function scanTicketInputFromFinding(finding: FindingRecord): ScanTicketInput | null {
  const watch = finding.watchBackgroundSource;
  if (watch && isWatchAppMapFinding(finding)) {
    return {
      kind: watchKindAsScanKind(watch.kind),
      pageUrl: watch.pageUrl,
      pageTitle: finding.applicationName || watch.pageUrl,
      description: finding.summary || finding.actual,
      viewport: watch.viewport,
      element: watch.element,
      severity: finding.severity,
      localDevice: false,
    };
  }
  const source = finding.publicScanSource ?? finding.localDeviceSource;
  if (!source) return null;
  if (!isPublicSiteScanFinding(finding) && !isLocalDeviceFinding(finding)) return null;
  return {
    kind: source.kind,
    pageUrl: source.pageUrl,
    pageTitle: finding.applicationName || source.pageUrl,
    description: finding.summary || finding.actual,
    viewport: source.viewport,
    element: source.element,
    severity: finding.severity,
    localDevice: isLocalDeviceFinding(finding),
  };
}

function needsJourneySteps(finding: FindingRecord): boolean {
  if (!finding.reproduction?.dsl) return false;
  if (isPublicSiteScanFinding(finding) || isLocalDeviceFinding(finding) || isWatchAppMapFinding(finding)) {
    return false;
  }
  if (finding.reproSteps.length >= 3) return false;
  const parsed = parseDsl(finding.reproduction.dsl);
  if (!parsed.ok) return false;
  return parsed.dsl.steps.some((step) => step.op === "navigate" || step.op === "click" || step.op === "fill");
}

/** Derive mockup-quality ticket fields without extra browser or AI work. */
export function presentFindingRecord(finding: FindingRecord): FindingRecord {
  const scanInput = scanTicketInputFromFinding(finding);
  let presented: FindingRecord = finding;
  if (scanInput) {
    const ticket = buildScanFindingTicket(scanInput);
    presented = {
      ...finding,
      title: ticket.title,
      reproSteps: ticket.reproSteps,
      expected: ticket.expected,
      actual: ticket.actual,
      impact: ticket.impact,
    };
  } else if (needsJourneySteps(finding) && finding.reproduction?.dsl) {
    const parsed = parseDsl(finding.reproduction.dsl);
    if (parsed.ok) {
      const steps = reproStepsFromDsl(parsed.dsl);
      if (steps.length > 0) {
        presented = {
          ...finding,
          reproSteps: steps,
          impact: finding.impact?.trim() ? finding.impact : finding.whyItMatters || finding.impact,
        };
      }
    }
  } else if (!finding.impact?.trim() && finding.whyItMatters?.trim()) {
    presented = { ...finding, impact: finding.whyItMatters };
  }
  return applyStoredPresentationToFinding(presented);
}

export function highlightBoxFromFinding(finding: FindingRecord): HighlightBox | null {
  const box = finding.publicScanSource?.highlightBox ?? finding.localDeviceSource?.highlightBox;
  if (box && box.width >= 1 && box.height >= 1) return box;
  const region = finding.region;
  if (region && region.width >= 1 && region.height >= 1) {
    return { x: region.x, y: region.y, width: region.width, height: region.height };
  }
  return null;
}

/** True when the finding names a specific on-page target (not a page-wide issue). */
export function findingHasElementInQuestion(finding: FindingRecord): boolean {
  const source = finding.publicScanSource ?? finding.localDeviceSource ?? finding.watchBackgroundSource;
  const element = source?.element?.trim();
  if (!element) return false;
  if (finding.region?.selector?.trim()) return true;
  if (source?.kind === "console") return false;
  return true;
}

export function screenshotHighlightFromFinding(finding: FindingRecord): ScreenshotHighlightRegion | null {
  const box = highlightBoxFromFinding(finding);
  if (!box) return null;
  const source = finding.publicScanSource ?? finding.localDeviceSource;
  const viewport =
    finding.viewportWidth && finding.viewportHeight
      ? { width: finding.viewportWidth, height: finding.viewportHeight }
      : viewportSizeForHighlight(source?.viewport ?? null);
  return highlightRegionFromBox(box, viewport);
}

export function viewportSizeForHighlight(viewport: string | null): { width: number; height: number } {
  const parsed = parseViewportPhrase(viewport);
  if (parsed) return { width: parsed.width, height: parsed.height };
  if (viewport?.includes("Mobile")) return { width: 390, height: 844 };
  return { width: 1440, height: 900 };
}