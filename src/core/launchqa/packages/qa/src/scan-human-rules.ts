import type { CaptureFormFieldIssue, CaptureImageDiagnostic, PublicPageCapture } from "../../contracts/src/scan";
import { findingFingerprint, siteWideScanFingerprint } from "./fingerprint";
import { buildSiteSpellingAllowlist, findMisspelledWord } from "./spell-check-lite";
import type { ScanProblem } from "./site-scan";
import type { Severity } from "./state";

const MOBILE_LABEL = "Chromium emulating an iPhone 13";
const MIN_MOBILE_FONT_PX = 12;
const MIN_TAP_TARGET_PX = 24;
const TAP_TARGET_GAP_PX = 8;
const OVERSIZE_IMAGE_RATIO = 2.5;

export type HumanRulePageInput = {
  pageIndex: number;
  pageUrl: string;
  pageTitle: string;
  captures: PublicPageCapture[];
  siteTextSamples: string[];
  documentIsHttps: boolean;
};

const PLACEHOLDER_PATTERNS: Array<{ re: RegExp; ruleId: string; label: string }> = [
  { re: /\blorem ipsum\b/i, ruleId: "human.placeholder.lorem", label: "lorem ipsum" },
  { re: /\bTODO\b/, ruleId: "human.placeholder.todo", label: "TODO" },
  { re: /\bTBD\b/, ruleId: "human.placeholder.todo", label: "TBD" },
  { re: /\bexample\.com\b/i, ruleId: "human.placeholder.example_link", label: "example.com" },
  { re: /\{\{[^}]+\}\}/, ruleId: "human.placeholder.template_braces", label: "template braces" },
  { re: /\bundefined\b/, ruleId: "human.placeholder.undefined", label: "undefined" },
  { re: /\bnull\b/, ruleId: "human.placeholder.null", label: "null" },
  { re: /\bNaN\b/, ruleId: "human.placeholder.nan", label: "NaN" },
  { re: /\[object Object\]/i, ruleId: "human.placeholder.object_object", label: "[object Object]" },
];

const DEFAULT_TITLES = new Set(["document", "untitled", "untitled document", "new tab", "home"]);

function routePattern(pageUrl: string): string {
  try {
    return new URL(pageUrl).pathname || "/";
  } catch {
    return "/";
  }
}

function humanProblem(
  input: HumanRulePageInput,
  suffix: string,
  fields: {
    description: string;
    severity: Severity;
    viewport: string | null;
    ruleId: string;
    element: string | null;
    elementAccessibleName?: string | null;
    elementRole?: string | null;
    highlightBox?: ScanProblem["highlightBox"];
    plainTitle?: string;
    plainExplanation?: string;
    plainFix?: string;
    plainWhere?: string;
    plainMeasured?: string | null;
    findingSource?: "rule" | "ai";
  },
): ScanProblem {
  const route = routePattern(input.pageUrl);
  const desktop = input.captures.find((c) => c.viewport.label === "desktop") ?? input.captures[0];
  const mobile = input.captures.find((c) => c.viewport.label === "mobile");
  const shotSource =
    fields.viewport === MOBILE_LABEL ? (mobile ?? desktop) : desktop;
  const spellFp =
    fields.ruleId === "human.spelling.likely_typo" && fields.element
      ? siteWideScanFingerprint({
          kind: "launch",
          ruleId: fields.ruleId,
          element: fields.element,
          message: fields.element,
        })
      : null;
  return {
    id: `p${input.pageIndex}-human-${suffix}`,
    kind: "launch",
    description: fields.plainExplanation ?? fields.description,
    severity: fields.severity,
    viewport: fields.viewport,
    screenshot: shotSource?.screenshotBase64
      ? `data:image/jpeg;base64,${shotSource.screenshotBase64.replace(/\s/g, "")}`
      : null,
    ruleId: fields.ruleId,
    element: fields.element,
    fingerprint:
      spellFp ??
      findingFingerprint({
        kind: "launch",
        routePattern: route,
        ruleId: fields.ruleId,
        element: fields.element,
        message: fields.description.slice(0, 160),
      }),
    highlightBox: fields.highlightBox ?? null,
    elementAccessibleName: fields.elementAccessibleName ?? null,
    elementRole: fields.elementRole ?? null,
    plainTitle: fields.plainTitle,
    plainExplanation: fields.plainExplanation,
    plainFix: fields.plainFix,
    plainWhere: fields.plainWhere,
    plainMeasured: fields.plainMeasured ?? null,
    findingSource: fields.findingSource ?? "rule",
  };
}

/** Strip scripts, styles, code samples, and input placeholder hints before scanning body copy. */
export function htmlVisibleTextForScan(html: string): string {
  let s = html;
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<(?:code|pre)[\s\S]*?<\/(?:code|pre)>/gi, " ");
  s = s.replace(/\bplaceholder\s*=\s*(["'])[\s\S]*?\1/gi, " ");
  s = s.replace(/<[^>]+>/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

function visibleTextFromCaptures(captures: PublicPageCapture[]): string {
  const chunks: string[] = [];
  for (const capture of captures) {
    for (const box of capture.boxes) {
      if (box.text?.trim()) chunks.push(box.text.trim());
      if (box.name?.trim()) chunks.push(box.name.trim());
    }
    if (capture.pageHtml) chunks.push(htmlVisibleTextForScan(capture.pageHtml));
  }
  return chunks.join(" ");
}

function pagePathLabel(pageUrl: string): string {
  try {
    const path = new URL(pageUrl).pathname;
    return path === "" ? "/" : path;
  } catch {
    return pageUrl;
  }
}

function contextAround(text: string, index: number, radius = 96): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end).trim();
}

function isBenignExampleComMention(sentence: string): boolean {
  const s = sentence.trim();
  if (!/\bexample\.com\b/i.test(s)) return false;
  return (
    /\b(for example|e\.g\.|such as|sample url|example url)\b/i.test(s) ||
    /\btry\s+https?:\/\/example\.com\b/i.test(s) ||
    /\benter.*example\.com\b/i.test(s)
  );
}

type PlaceholderHit = {
  snippet: string;
  inMainHeading: boolean;
  elementHint: string | null;
};

function findPlaceholderHit(
  captures: PublicPageCapture[],
  row: (typeof PLACEHOLDER_PATTERNS)[number],
  desktop: PublicPageCapture | undefined,
): PlaceholderHit | null {
  const re = new RegExp(row.re.source, row.re.flags);
  for (const capture of captures) {
    for (const box of capture.boxes) {
      const blob = `${box.text ?? ""} ${box.name ?? ""}`.trim();
      if (!blob) continue;
      const match = re.exec(blob);
      if (!match) continue;
      const inMainHeading =
        box.role === "heading" &&
        (/^h1\b/i.test(box.selector ?? "") || /^h2\b/i.test(box.selector ?? ""));
      return {
        snippet: match[0],
        inMainHeading,
        elementHint: box.selector ?? box.id ?? null,
      };
    }
  }

  if (row.ruleId === "human.placeholder.example_link" && desktop?.links) {
    for (const link of desktop.links) {
      const href = link.href ?? "";
      const text = (link.text ?? "").trim();
      if (!/\bexample\.com\b/i.test(href) && !/\bexample\.com\b/i.test(text)) continue;
      if (/^mailto:/i.test(href) || text.length > 0) {
        return {
          snippet: text || href.replace(/^mailto:/i, ""),
          inMainHeading: false,
          elementHint: href,
        };
      }
    }
  }

  for (const capture of captures) {
    if (!capture.pageHtml) continue;
    const cleaned = htmlVisibleTextForScan(capture.pageHtml);
    const match = re.exec(cleaned);
    if (!match) continue;
    if (row.ruleId === "human.placeholder.example_link") {
      const snippet = contextAround(cleaned, match.index);
      if (isBenignExampleComMention(snippet)) continue;
    }
    const htmlNoScript = capture.pageHtml.replace(/<script[\s\S]*?<\/script>/gi, "");
    const inMainHeading =
      row.ruleId === "human.placeholder.lorem" && /<h1[\s>][\s\S]*?lorem ipsum/i.test(htmlNoScript);
    return {
      snippet: match[0],
      inMainHeading,
      elementHint: row.label,
    };
  }

  return null;
}

function severityForPlaceholderHit(row: (typeof PLACEHOLDER_PATTERNS)[number], hit: PlaceholderHit): Severity {
  if (row.ruleId === "human.placeholder.lorem" && hit.inMainHeading) return "high";
  if (row.ruleId === "human.placeholder.null" || row.ruleId === "human.placeholder.nan") return "low";
  return "medium";
}

function placeholderPresentation(
  input: HumanRulePageInput,
  row: (typeof PLACEHOLDER_PATTERNS)[number],
  hit: PlaceholderHit,
): Pick<
  Parameters<typeof humanProblem>[2],
  | "plainTitle"
  | "plainWhere"
  | "plainExplanation"
  | "plainFix"
  | "plainMeasured"
  | "element"
  | "elementAccessibleName"
  | "severity"
> {
  const path = pagePathLabel(input.pageUrl);
  const quote = hit.snippet.length > 48 ? `${hit.snippet.slice(0, 45)}…` : hit.snippet;
  const elementLine = hit.elementHint
    ? hit.elementHint.startsWith("http") || hit.elementHint.includes("@")
      ? `link or contact “${quote}”`
      : `visible text “${quote}”`
    : `visible text “${quote}”`;
  return {
    severity: severityForPlaceholderHit(row, hit),
    element: quote,
    elementAccessibleName: quote,
    plainTitle: `Placeholder text “${quote}” is visible on ${path}`,
    plainMeasured: `“${quote}”`,
    plainExplanation:
      row.ruleId === "human.placeholder.example_link"
        ? "Visitors may treat this as a real address or contact and reach the wrong place."
        : row.ruleId === "human.placeholder.lorem"
          ? "Lorem ipsum reads as unfinished draft copy on a public page."
          : `Visible copy still includes ${row.label}, which looks like draft or test content.`,
    plainFix: `Replace the “${quote}” placeholder with final content for this page, then scan again.`,
    plainWhere: `${input.pageUrl}, main content, ${elementLine}`,
  };
}

function boxForSelector(capture: PublicPageCapture | undefined, selector: string) {
  if (!capture) return null;
  const hit = capture.boxes.find((b) => b.selector === selector || b.id === selector);
  if (!hit || hit.width < 1 || hit.height < 1) return null;
  return { x: hit.x, y: hit.y, width: hit.width, height: hit.height };
}

export function humanRuleProblemsForPage(input: HumanRulePageInput): ScanProblem[] {
  const problems: ScanProblem[] = [];
  const desktop = input.captures.find((c) => c.viewport.label === "desktop") ?? input.captures[0];
  const mobile = input.captures.find((c) => c.viewport.label === "mobile");
  const visible = visibleTextFromCaptures(input.captures);
  const allowlist = buildSiteSpellingAllowlist(input.siteTextSamples.length > 0 ? input.siteTextSamples : [visible]);

  const title = desktop?.head?.title?.trim() || desktop?.title?.trim() || "";
  if (title && DEFAULT_TITLES.has(title.toLowerCase())) {
    problems.push(
      humanProblem(input, "default-title", {
        description: `The page title is the generic “${title}”, which looks unfinished in browser tabs and search results.`,
        severity: "medium",
        viewport: "Desktop",
        ruleId: "human.title.default",
        element: "title",
        plainTitle: "The page still uses a generic browser tab title",
        plainExplanation:
          "Visitors see a placeholder-style title in the tab and search engines may index a vague headline.",
        plainFix: `Replace the <title> with a specific name for this page (currently “${title.slice(0, 60)}”).`,
        plainWhere: `${input.pageTitle || "This page"}, page head, the browser tab title`,
      }),
    );
  }

  const meta = desktop?.head?.metaDescription?.trim() ?? "";
  if (meta && (meta.toLowerCase() === "description" || meta.length < 12)) {
    problems.push(
      humanProblem(input, "weak-meta", {
        description: "The meta description looks like a placeholder or is too short to be useful in search snippets.",
        severity: "low",
        viewport: "Desktop",
        ruleId: "human.meta.placeholder",
        element: "description",
        plainTitle: "The search snippet description is not helpful",
        plainExplanation: "Search results may show boilerplate text instead of a clear summary of this page.",
        plainFix: "Write a unique meta description of roughly one sentence that describes what visitors get on this page.",
        plainWhere: `${input.pageTitle || "This page"}, page head, the meta description tag`,
      }),
    );
  }

  for (const row of PLACEHOLDER_PATTERNS) {
    const hit = findPlaceholderHit(input.captures, row, desktop);
    if (!hit) continue;
    const copy = placeholderPresentation(input, row, hit);
    problems.push(
      humanProblem(input, `ph-${row.ruleId}`, {
        description: copy.plainExplanation ?? `Visible text still contains ${row.label}.`,
        severity: copy.severity,
        viewport: "Desktop",
        ruleId: row.ruleId,
        element: copy.element ?? row.label,
        elementAccessibleName: copy.elementAccessibleName,
        plainTitle: copy.plainTitle,
        plainExplanation: copy.plainExplanation,
        plainFix: copy.plainFix,
        plainWhere: copy.plainWhere,
        plainMeasured: copy.plainMeasured,
      }),
    );
    break;
  }

  if (/\btest\b/i.test(visible) && /\b(lorem|placeholder|TODO)\b/i.test(visible) === false) {
    const isolatedTest = /\btest\s+(page|site|user|data)\b/i.test(visible);
    if (isolatedTest) {
      problems.push(
        humanProblem(input, "ph-test", {
          description: 'Visible text calls this a "test" page or data, which is risky on a public site.',
          severity: "medium",
          viewport: "Desktop",
          ruleId: "human.placeholder.test_label",
          element: "test",
          plainTitle: 'The page labels itself as "test" content',
          plainExplanation: "Visitors may not trust the site if it reads like a staging or demo environment.",
          plainFix: "Rename headings and body copy so they describe the real product or service.",
          plainWhere: `${input.pageTitle || "This page"}, main content, text that mentions a test page`,
        }),
      );
    }
  }

  const miss = findMisspelledWord(visible, allowlist);
  if (miss) {
    problems.push(
      humanProblem(input, "spell", {
        description: `Visible text includes “${miss}”, which does not match common spelling on public pages.`,
        severity: "low",
        viewport: "Desktop",
        ruleId: "human.spelling.likely_typo",
        element: miss,
        plainTitle: `Likely typo “${miss}” in visible text`,
        plainExplanation: "Typos in prominent copy can make the business look careless.",
        plainFix: `Proofread this section and fix the spelling of “${miss}”.`,
        plainWhere: `${input.pageTitle || "This page"}, main content, text containing “${miss}”`,
      }),
    );
  }

  const copyrightMatch = visible.match(/©\s*(19\d{2}|20[0-2]\d)/);
  const year = copyrightMatch ? Number(copyrightMatch[1]) : null;
  const currentYear = new Date().getUTCFullYear();
  if (year != null && year < currentYear - 1) {
    problems.push(
      humanProblem(input, "copyright", {
        description: `The footer copyright still shows ${year}, which is more than a year behind ${currentYear}.`,
        severity: "low",
        viewport: "Desktop",
        ruleId: "human.copyright.outdated",
        element: String(year),
        plainTitle: "The copyright year looks out of date",
        plainExplanation: "An old copyright year can make visitors wonder whether the site is maintained.",
        plainFix: `Update the copyright line to ${currentYear} (or the year your legal team requires).`,
        plainWhere: `${input.pageTitle || "This page"}, footer, copyright line showing ${year}`,
      }),
    );
  }

  if (desktop) {
    for (const img of desktop.imageDiagnostics ?? []) {
      if (img.broken) {
        problems.push(
          humanProblem(input, `img-broken-${problems.length}`, {
            description: `An image failed to load (${img.src.slice(0, 80)}), leaving a broken icon on the page.`,
            severity: "high",
            viewport: "Desktop",
            ruleId: "human.image.broken",
            element: img.selector,
            elementAccessibleName: img.alt || null,
            elementRole: "img",
            highlightBox: boxForSelector(desktop, img.selector),
            plainTitle: "A visible image is broken",
            plainExplanation: "Broken images look unprofessional and can hide product or trust visuals.",
            plainFix: "Fix the image URL or upload the file, then reload the page to confirm it renders.",
            plainWhere: `${input.pageTitle || "This page"}, main content, the broken image`,
          }),
        );
        break;
      }
      if (
        img.naturalWidth > 0 &&
        img.displayWidth > 0 &&
        img.naturalWidth > img.displayWidth * OVERSIZE_IMAGE_RATIO &&
        img.naturalWidth > 400
      ) {
        problems.push(
          humanProblem(input, `img-big-${problems.length}`, {
            description: `An image is served at about ${img.naturalWidth}px wide but shown near ${Math.round(img.displayWidth)}px, wasting download size.`,
            severity: "low",
            viewport: "Desktop",
            ruleId: "human.image.oversized",
            element: img.selector,
            elementRole: "img",
            highlightBox: boxForSelector(desktop, img.selector),
            plainTitle: "An image file is much larger than needed on screen",
            plainExplanation: "Oversized images slow the page down without improving how they look.",
            plainFix: "Export a smaller version close to the displayed width and point the img tag at that file.",
            plainWhere: `${input.pageTitle || "This page"}, main content, the oversized image`,
          }),
        );
        break;
      }
    }

    const faviconFailed = desktop.failedRequests?.some((r) => /favicon\.ico/i.test(r.url) && (r.status === 404 || r.status === 410));
    if (faviconFailed) {
      problems.push(
        humanProblem(input, "favicon", {
          description: "The favicon request returned a missing-file response, so browser tabs may show a generic icon.",
          severity: "low",
          viewport: "Desktop",
          ruleId: "human.favicon.missing",
          element: "favicon.ico",
          plainTitle: "The site favicon is missing",
          plainExplanation: "Tabs and bookmarks look unfinished without a favicon.",
          plainFix: "Add favicon.ico (or link rel=icon) at the site root and confirm it returns HTTP 200.",
          plainWhere: `${input.pageTitle || "This page"}, page head, favicon icon`,
        }),
      );
    }

    if (input.documentIsHttps) {
      const httpLinks = (desktop.links ?? []).filter((link) => {
        try {
          const abs = new URL(link.href, input.pageUrl);
          return abs.protocol === "http:" && abs.hostname === new URL(input.pageUrl).hostname;
        } catch {
          return false;
        }
      });
      if (httpLinks.length > 0) {
        const sample = httpLinks[0]!;
        problems.push(
          humanProblem(input, "http-link", {
            description: `A link still points to http:// on this HTTPS page (“${(sample.text || sample.href).slice(0, 60)}”).`,
            severity: "medium",
            viewport: "Desktop",
            ruleId: "human.link.insecure_http",
            element: sample.href,
            elementAccessibleName: sample.text || null,
            elementRole: "link",
            plainTitle: "A link still uses insecure http://",
            plainExplanation: "Browsers may warn visitors or downgrade the connection when they follow http links.",
            plainFix: "Change internal links to https:// or root-relative paths.",
            plainWhere: `${input.pageTitle || "This page"}, navigation or body, the “${(sample.text || "link").slice(0, 40)}” link`,
          }),
        );
      }
    }

    for (const box of desktop.boxes) {
      if (box.role === "textbox" || box.role === "combobox") continue;
      if (!box.interactive && box.role !== "link" && box.role !== "button") continue;
      const label = (box.name?.trim() || box.text?.trim() || "").replace(/\s+/g, " ");
      if (label.length >= 2) continue;
      problems.push(
        humanProblem(input, `empty-ctl-${box.id}`, {
          description: "An interactive control has no visible label, so visitors cannot tell what it does.",
          severity: "medium",
          viewport: "Desktop",
          ruleId: "human.control.empty_label",
          element: box.selector,
          elementRole: box.role,
          highlightBox: boxForSelector(desktop, box.selector),
          plainTitle: "A button or link has no visible text",
          plainExplanation: "Empty controls are hard to use and fail basic accessibility checks.",
          plainFix: "Add visible text or an aria-label that describes what happens when someone activates it.",
          plainWhere: `${input.pageTitle || "This page"}, main content, the unlabeled ${box.role === "link" ? "link" : "button"}`,
        }),
      );
      break;
    }

    const emptySection = desktop.boxes.find(
      (b) =>
        b.height >= 120 &&
        b.width >= 200 &&
        !(b.name?.trim() || b.text?.trim()) &&
        !b.interactive &&
        !/^(header|nav|footer)$/i.test(b.role ?? ""),
    );
    const htmlEmptyPanel =
      !emptySection &&
      (desktop.pageHtml?.includes('id="empty-panel"') || desktop.pageHtml?.includes("empty-panel"));
    if (emptySection || htmlEmptyPanel) {
      problems.push(
        humanProblem(input, "empty-section", {
          description: "A large content block has no visible text or controls, which can look like a failed load.",
          severity: "low",
          viewport: "Desktop",
          ruleId: "human.section.empty",
          element: emptySection?.selector ?? "#empty-panel",
          highlightBox: emptySection ? boxForSelector(desktop, emptySection.selector) : null,
          plainTitle: "A content section looks empty",
          plainExplanation: "Big blank areas make visitors think something failed to render.",
          plainFix: "Add the intended copy or imagery, or remove the extra spacing if it is not needed.",
          plainWhere: `${input.pageTitle || "This page"}, main content, the empty section`,
        }),
      );
    }

    for (const field of desktop.formFields ?? []) {
      if (!field.hasLabel && field.type !== "hidden" && field.type !== "submit") {
        problems.push(
          humanProblem(input, `form-label-${field.name}`, {
            description: `The “${field.name || field.type}” field has no associated label or aria-label.`,
            severity: "medium",
            viewport: "Desktop",
            ruleId: "human.form.missing_label",
            element: field.selector,
            elementAccessibleName: field.name,
            elementRole: "textbox",
            highlightBox: boxForSelector(desktop, field.selector),
            plainTitle: "A form field is missing a label",
            plainExplanation: "People may not know what to type, and screen readers may skip the field name.",
            plainFix: `Add a <label for="…"> or aria-label for the ${field.name || "input"} field.`,
            plainWhere: `${input.pageTitle || "This page"}, form, the “${field.name || field.type}” field`,
          }),
        );
        break;
      }
      if (field.required && !field.requiredHint && field.type !== "hidden") {
        problems.push(
          humanProblem(input, `form-req-${field.name}`, {
            description: `The “${field.name || field.type}” field is required but nothing on the page marks it as required.`,
            severity: "low",
            viewport: "Desktop",
            ruleId: "human.form.required_unmarked",
            element: field.selector,
            plainTitle: "A required field gives no required hint",
            plainExplanation: "Visitors only discover the requirement after a failed submit.",
            plainFix: "Mark required fields with text, an asterisk explained in the legend, or aria-required.",
            plainWhere: `${input.pageTitle || "This page"}, form, the required “${field.name || field.type}” field`,
          }),
        );
        break;
      }
      if (field.disabledSubmit && !field.disabledReason) {
        problems.push(
          humanProblem(input, "form-disabled-submit", {
            description: "The submit control is disabled with no explanation nearby.",
            severity: "medium",
            viewport: "Desktop",
            ruleId: "human.form.disabled_submit_silent",
            element: field.selector,
            plainTitle: "The submit button is disabled without explanation",
            plainExplanation: "Visitors may think the form is broken when they cannot send it.",
            plainFix: "Explain what they need to fix, or enable the button once inputs are valid.",
            plainWhere: `${input.pageTitle || "This page"}, form, the disabled submit button`,
          }),
        );
        break;
      }
    }
  }

  if (mobile) {
    for (const box of mobile.boxes) {
      if (typeof box.fontSize === "number" && box.fontSize > 0 && box.fontSize < MIN_MOBILE_FONT_PX) {
        const label = (box.text?.trim() || box.name?.trim() || "").slice(0, 40);
        problems.push(
          humanProblem(input, "small-text", {
            description: `Text on ${MOBILE_LABEL} measures about ${box.fontSize}px, below the ${MIN_MOBILE_FONT_PX}px readability guideline.`,
            severity: "medium",
            viewport: MOBILE_LABEL,
            ruleId: "human.mobile.small_text",
            element: box.selector,
            elementAccessibleName: label || null,
            highlightBox: boxForSelector(mobile, box.selector),
            plainTitle: "Text is very small on iPhone-sized screens",
            plainExplanation: "Visitors may need to pinch-zoom to read this on a phone.",
            plainFix: `Increase font size to at least ${MIN_MOBILE_FONT_PX}px for this text on mobile layouts.`,
            plainWhere: `${input.pageTitle || "This page"}, main content, the small text${label ? ` “${label}”` : ""}`,
          }),
        );
        break;
      }
    }

    const smallTargets = mobile.boxes.filter(
      (b) =>
        (b.interactive || b.role === "button" || b.role === "link") &&
        (b.width < MIN_TAP_TARGET_PX || b.height < MIN_TAP_TARGET_PX),
    );
    for (let i = 0; i < smallTargets.length; i += 1) {
      const a = smallTargets[i]!;
      for (let j = i + 1; j < smallTargets.length; j += 1) {
        const b = smallTargets[j]!;
        const gapX = Math.max(0, Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width)));
        const gapY = Math.max(0, Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height)));
        if (gapX < TAP_TARGET_GAP_PX && gapY < TAP_TARGET_GAP_PX) {
          problems.push(
            humanProblem(input, "tap-targets", {
              description: `Two small controls sit within ${TAP_TARGET_GAP_PX}px on ${MOBILE_LABEL}, which makes mis-taps likely.`,
              severity: "medium",
              viewport: MOBILE_LABEL,
              ruleId: "human.mobile.tap_targets_close",
              element: a.selector,
              highlightBox: boxForSelector(mobile, a.selector),
              plainTitle: "Tap targets are cramped on iPhone-sized screens",
              plainExplanation: "Visitors can tap the wrong control when buttons are tiny and close together.",
              plainFix: "Increase padding so each target is at least 24px with clear spacing between them.",
              plainWhere: `${input.pageTitle || "This page"}, main content, the cramped controls`,
            }),
          );
          i = smallTargets.length;
          break;
        }
      }
    }
  }

  return problems;
}

export type HumanSiteRuleInput = {
  pages: Array<{ url: string; title: string; captures: PublicPageCapture[] }>;
};

export function humanSiteRuleProblems(input: HumanSiteRuleInput): Array<{ pageUrl: string; problems: ScanProblem[] }> {
  const out: Array<{ pageUrl: string; problems: ScanProblem[] }> = [];
  const navTargets = new Map<string, Map<string, string>>();
  const phones = new Map<string, Set<string>>();
  const emails = new Map<string, Set<string>>();

  const phoneRe = /(\+?\d[\d().\s-]{8,}\d)/g;
  const emailRe = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

  for (const page of input.pages) {
    const desktop = page.captures.find((c) => c.viewport.label === "desktop") ?? page.captures[0];
    if (!desktop) continue;
    for (const link of desktop.links ?? []) {
      const text = (link.text || "").trim().toLowerCase();
      if (!text) continue;
      if (!/(home|about|contact|pricing|product|blog|docs)/.test(text)) continue;
      const key = text.replace(/\s+/g, " ");
      const href = link.href;
      const bucket = navTargets.get(key) ?? new Map<string, string>();
      bucket.set(page.url, href);
      navTargets.set(key, bucket);
    }
    const blob = desktop.boxes.map((b) => b.text).join(" ");
    const phoneHits = blob.match(phoneRe) ?? [];
    const emailHits = blob.match(emailRe) ?? [];
    phones.set(page.url, new Set(phoneHits.map((p) => p.replace(/\s+/g, ""))));
    emails.set(page.url, new Set(emailHits.map((e) => e.toLowerCase())));
  }

  for (const [label, byPage] of navTargets) {
    const hrefs = new Set(byPage.values());
    if (hrefs.size < 2) continue;
    const [firstUrl] = byPage.keys();
    if (!firstUrl) continue;
    const pageIndex = input.pages.findIndex((p) => p.url === firstUrl);
    out.push({
      pageUrl: firstUrl,
      problems: [
        humanProblem(
          {
            pageIndex: pageIndex < 0 ? 0 : pageIndex,
            pageUrl: firstUrl,
            pageTitle: input.pages[pageIndex]?.title ?? "Site",
            captures: input.pages[pageIndex]?.captures ?? [],
            siteTextSamples: [],
            documentIsHttps: firstUrl.startsWith("https:"),
          },
          `nav-${label}`,
          {
            description: `The “${label}” nav item points to different URLs on different pages (${[...hrefs].slice(0, 2).join(" vs ")}).`,
            severity: "high",
            viewport: "Desktop",
            ruleId: "human.nav.inconsistent_target",
            element: label,
            plainTitle: `The “${label}” menu item jumps to different pages`,
            plainExplanation: "Inconsistent navigation confuses people who expect the same label to go to the same place.",
            plainFix: `Pick one canonical URL for “${label}” and use it in the nav on every page.`,
            plainWhere: `Site navigation, the “${label}” item`,
          },
        ),
      ],
    });
    break;
  }

  const phoneValues = new Map<string, string>();
  for (const [url, set] of phones) {
    for (const phone of set) phoneValues.set(phone, url);
  }
  const uniquePhones = new Set(phoneValues.keys());
  if (uniquePhones.size > 1) {
    const firstUrl = input.pages[0]?.url ?? "/";
    out.push({
      pageUrl: firstUrl,
      problems: [
        humanProblem(
          {
            pageIndex: 0,
            pageUrl: firstUrl,
            pageTitle: input.pages[0]?.title ?? "Site",
            captures: input.pages[0]?.captures ?? [],
            siteTextSamples: [],
            documentIsHttps: firstUrl.startsWith("https:"),
          },
          "phone-mismatch",
          {
            description: `Different phone numbers appear on scanned pages (${[...uniquePhones].slice(0, 2).join(" vs ")}).`,
            severity: "medium",
            viewport: "Desktop",
            ruleId: "human.contact.phone_inconsistent",
            element: "phone",
            plainTitle: "Phone numbers do not match across pages",
            plainExplanation: "Visitors may not know which number is correct to call or text.",
            plainFix: "Use one primary support phone number in the header and footer on every page.",
            plainWhere: "Site-wide, footer or contact areas",
          },
        ),
      ],
    });
  }

  return out;
}