import { plainElementLabel } from "./finding-element-label";
import { closestPassingForeground } from "./scan-contrast";
import type { ScanProblem } from "./site-scan";
import type { Severity } from "./state";

const WORD_BOX = /\bbox(es)?\b/i;

export const BANNED_VISIBLE_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /nth-of-type/i, label: "nth-of-type selector" },
  { pattern: /\ba11y\./i, label: "a11y rule id" },
  { pattern: /Ensure elements with an ARIA role/i, label: "raw axe lead-in" },
  { pattern: /is marked clipped/i, label: "marked clipped" },
  { pattern: /boxes overlap by \d+% of the smaller box/i, label: "overlap percent jargon" },
  { pattern: /^\/[a-z0-9/_.-]+$/i, label: "bare request path" },
  { pattern: WORD_BOX, label: "word box" },
];

export function visibleTextFailsPlainEnglishCheck(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "empty";
  for (const rule of BANNED_VISIBLE_PATTERNS) {
    if (rule.pattern.test(trimmed)) return rule.label;
  }
  if (/html:nth-of-type|body:nth-of-type|div:nth-of-type\(\d+\)\s*>/i.test(trimmed)) {
    return "css selector chain";
  }
  return null;
}

export function sanitizeVisibleText(text: string, fallback: string): string {
  return visibleTextFailsPlainEnglishCheck(text) ? fallback : text.trim();
}

function isHexColor(value: string | null | undefined): boolean {
  const v = value?.trim().toLowerCase() ?? "";
  return /^#[0-9a-f]{6}$/.test(v);
}

function formatRatioOneDecimal(ratio: number): string {
  const rounded = Math.round(ratio * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function colorTonePhrase(hex: string): string {
  if (!isHexColor(hex)) return "text";
  const lum = luminance(hex);
  if (lum > 0.82) return "light text";
  if (lum > 0.55) return "gray text";
  if (lum > 0.25) return "text";
  return "dark text";
}

function backgroundTonePhrase(hex: string): string {
  if (!isHexColor(hex)) return "its background";
  const lum = luminance(hex);
  if (lum > 0.9) return "a white background";
  if (lum > 0.75) return "a light background";
  if (lum > 0.35) return "a mid-tone background";
  return "a dark background";
}

export function formatContrastMeasuredLine(problem: ScanProblem): string | null {
  const fg = problem.contrastForeground?.trim();
  const bg = problem.contrastBackground?.trim();
  const measured = problem.contrastMeasuredRatio;
  const minimum = problem.contrastMinimumRatio;
  if (!fg || !bg || !isHexColor(fg) || !isHexColor(bg) || measured == null || minimum == null) return null;
  return `${colorTonePhrase(fg)} on ${backgroundTonePhrase(bg)} (contrast ${formatRatioOneDecimal(measured)} to 1, needs at least ${formatRatioOneDecimal(minimum)} to 1)`;
}

function pagePathFromUrl(pageUrl: string): string {
  try {
    return new URL(pageUrl).pathname || "/";
  } catch {
    return pageUrl;
  }
}

function pageNameFromTitle(pageTitle: string, pageUrl: string): string {
  const title = pageTitle.trim();
  const path = pagePathFromUrl(pageUrl);
  if (title && title.length < 80 && !title.startsWith("http")) {
    if (path === "/" && /home/i.test(title)) return "Homepage";
    return title;
  }
  return path === "/" ? "Homepage" : path;
}

function sectionFromSelector(selector: string | null, role: string | null): string {
  if (selector && /\bfooter\b/i.test(selector)) return "footer";
  if (selector && /\b(header|banner)\b/i.test(selector)) return "top menu";
  if (selector && /\bnav\b/i.test(selector)) return "navigation";
  if (selector && /\bform\b/i.test(selector)) return "form";
  if (selector && /\bhero\b/i.test(selector)) return "hero";
  if (role === "heading") return "heading area";
  return "page";
}

export type FindingElementType =
  | "button"
  | "link"
  | "heading"
  | "body_text"
  | "input_label"
  | "image"
  | "nav_item"
  | "footer"
  | "control";

export function detectElementType(problem: ScanProblem): FindingElementType {
  const role = problem.elementRole?.trim().toLowerCase() ?? "";
  const selector = problem.element?.trim().toLowerCase() ?? "";
  if (selector.includes("footer") || /\bfooter\b/i.test(selector)) return "footer";
  if (role === "link" || selector.startsWith("a")) return "link";
  if (role === "button" || selector.includes("button")) return "button";
  if (role === "img" || selector.includes("img")) return "image";
  if (role === "heading" || /^h[1-6]/.test(selector)) return "heading";
  if (role === "navigation" || selector.includes("nav")) return "nav_item";
  if (role === "textbox" || role === "combobox" || selector.includes("label")) return "input_label";
  if (problem.kind === "contrast") return "body_text";
  return "control";
}

export function plainWhereForProblem(problem: ScanProblem, pageTitle: string, pageUrl?: string): string {
  if (problem.plainWhere?.trim()) {
    return problem.plainWhere.trim();
  }
  const pageLabel = pageUrl?.trim()
    ? pageNameFromTitle(pageTitle, pageUrl)
    : pageNameFromTitle(pageTitle, pageTitle);
  if (problem.kind === "console") {
    return `${pageLabel}, browser console while the page loads`;
  }
  if (problem.kind === "request") {
    return `${pageLabel}, network requests while the page loads`;
  }
  if (problem.kind === "launch" && problem.ruleId === "launch.hidden.robots_site") {
    return "Whole site, robots.txt";
  }
  const section = sectionFromSelector(problem.element, problem.elementRole ?? null);
  const name = problem.elementAccessibleName?.trim();
  const label = name
    ? `the “${truncateQuote(name)}” ${detectElementType(problem) === "link" ? "link" : detectElementType(problem) === "button" ? "button" : "text"}`
    : plainElementLabel({
        selector: problem.element,
        accessibleName: problem.elementAccessibleName,
        role: problem.elementRole,
      });
  return `${pageLabel}, ${section}, ${label}`;
}

function titleWords(text: string, maxWords = 10): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return `${words.slice(0, maxWords).join(" ")}…`;
}

function parseBrokenLink(description: string): { label: string; status: number } | null {
  const match = description.match(/^(.+?) points to .+?, which returned (\d+)\.$/);
  if (!match) return null;
  const status = Number(match[2]);
  if (!Number.isFinite(status)) return null;
  return { label: match[1]!.trim(), status };
}

export function plainTitleForProblem(problem: ScanProblem, pageTitle: string): string {
  const name = problem.elementAccessibleName?.trim();
  const elementType = detectElementType(problem);
  const quoted = name ? `“${truncateQuote(name)}”` : null;
  if (problem.kind === "contrast") {
    if (elementType === "footer") return titleWords("Footer link text is too faint against its background");
    if (elementType === "button" && quoted) {
      return titleWords(`${quoted} button text is hard to read on its background`);
    }
    if (elementType === "link" && quoted) {
      return titleWords(`${quoted} link text is too faint against its background`);
    }
    if (quoted) return titleWords(`${quoted} is too faint to read`);
    return titleWords("Text is too faint against its background");
  }
  if (problem.kind === "link") {
    const link = parseBrokenLink(problem.description);
    const label = link?.label ?? (quoted ? quoted.replace(/"/g, "") : "A");
    if (link?.status === 404) return titleWords(`${label} link goes to a broken page (404)`);
    if (link) return titleWords(`${label} link returns an error (${link.status})`);
    return titleWords("A link goes to a broken page");
  }
  if (problem.ruleId.startsWith("interaction.")) {
    if (elementType === "button" && quoted) return titleWords(`${quoted} button does not respond when clicked`);
    return titleWords("A button does not respond when clicked");
  }
  if (problem.ruleId === "overlap") {
    if (quoted) return titleWords(`${quoted} is covered on Chromium emulating an iPhone 13`);
    return titleWords("A control is covered on Chromium emulating an iPhone 13");
  }
  if (problem.ruleId.includes("overflow")) {
    return titleWords("Content overflows the screen on Chromium emulating an iPhone 13");
  }
  if (problem.ruleId.startsWith("a11y.")) {
    if (problem.ruleId.includes("aria") || problem.ruleId.includes("role")) {
      return titleWords("A menu may confuse screen readers");
    }
    if (problem.ruleId.includes("alt") || elementType === "image") {
      return titleWords("An image is missing helpful alt text");
    }
    return titleWords("An accessibility problem was found on this page");
  }
  if (problem.kind === "secret") return titleWords("A secret value is visible on the page");
  if (problem.kind === "console") return titleWords("JavaScript errors show up in the browser console");
  if (problem.kind === "request") return titleWords("The page fails to load a needed file");
  if (problem.ruleId.startsWith("human.placeholder.")) {
    const label = problem.elementAccessibleName?.trim() || problem.element?.trim() || "placeholder text";
    return titleWords(`Placeholder text “${truncateQuote(label)}” is still visible`);
  }
  if (problem.ruleId.startsWith("human.")) {
    return titleWords(problem.description.slice(0, 120));
  }
  return titleWords("A quality problem was found on this page");
}

function truncateQuote(text: string): string {
  return text.length > 40 ? `${text.slice(0, 37).trimEnd()}…` : text;
}

function regionFromSelector(selector: string | null): string | null {
  if (!selector) return null;
  if (/\bfooter\b/i.test(selector)) return "footer";
  if (/\bheader\b/i.test(selector)) return "header";
  if (/\bnav\b/i.test(selector)) return "navigation";
  return null;
}

function consoleErrorText(description: string): string {
  const match = description.match(/console reported an error:\s*(.+)$/i);
  return (match?.[1] ?? description).trim();
}

/** Concrete measured line (error text, URL status, contrast numbers, and similar). */
export function plainMeasuredForProblem(problem: ScanProblem, pageUrl?: string): string | null {
  if (problem.kind === "contrast") {
    return formatContrastMeasuredLine(problem);
  }
  if (problem.kind === "console") {
    const text = consoleErrorText(problem.description);
    const path = pageUrl ? pagePathFromUrl(pageUrl) : null;
    return path ? `Error on ${path}: ${text}` : text;
  }
  if (problem.kind === "request" || problem.kind === "link") {
    const detail = problem.description.trim();
    return detail.length >= 8 ? detail : null;
  }
  if (problem.kind === "launch") {
    const detail = problem.description.trim();
    return detail.length >= 12 ? detail : null;
  }
  return null;
}

export function plainExplanationForProblem(problem: ScanProblem): string {
  if (problem.kind === "launch") {
    switch (problem.ruleId) {
      case "launch.title.missing":
        return "Browser tabs and search results look unnamed without a title.";
      case "launch.meta.description.missing":
        return "Search results show random page text instead of your summary.";
      case "launch.canonical.missing":
        return "Search engines may pick the wrong URL when a page has no canonical.";
      case "launch.canonical.staging":
        return "A staging canonical tells search engines not to treat this as the live page.";
      case "launch.canonical.other_host":
        return "A canonical on another host can send traffic away from this site.";
      case "launch.preview.missing_both":
        return "Shared links may show no headline or image in chat and social apps.";
      case "launch.preview.missing_og_title":
        return "Shared links may show a generic headline instead of this page's title.";
      case "launch.preview.missing_og_image":
        return "Links shared on social media show no preview image.";
      case "launch.image.missing_alt":
        return "Screen readers and broken-image cases leave visitors without a description of the image.";
      case "launch.mixed_content.http_resource":
        return "Browsers may block insecure scripts or media on an HTTPS page.";
      case "launch.mobile.missing_viewport_meta":
        return "Phones may shrink the desktop layout and make text hard to read.";
      case "launch.mobile.horizontal_overflow":
        return "Visitors may need to scroll sideways to read content on a phone.";
      case "launch.security.headers_advice":
        return "Browsers get fewer protections against clickjacking and content sniffing.";
      case "launch.page.slow_full_load":
        return "Heavy pages feel sluggish even when the main content eventually appears.";
      case "launch.hidden.noindex_meta_robots":
      case "launch.hidden.noindex_meta_googlebot":
      case "launch.hidden.noindex_header":
        return "Search engines skip pages that stay marked noindex after launch.";
      case "launch.hidden.robots_site":
        return "A site-wide robots.txt block stops crawlers from indexing any public page.";
      case "launch.https.no_redirect":
        return "Visitors who type http may see warnings or land on the wrong version of the site.";
      default:
        return "This launch check affects how people and search engines see the site.";
    }
  }
  if (problem.kind === "contrast") {
    const line = formatContrastMeasuredLine(problem);
    if (line) {
      return `${line}. Visitors may struggle to read this on the page.`;
    }
    return "Text does not stand out enough from its background, so visitors may struggle to read it.";
  }
  if (problem.kind === "link") {
    const link = parseBrokenLink(problem.description);
    if (link?.status === 404) return "Visitors who follow this link reach a missing page instead of the content they expected.";
    if (link) return "Visitors who follow this link hit an error page instead of the content they expected.";
    return "Visitors who follow this link may hit an error instead of the content they expected.";
  }
  if (problem.ruleId.startsWith("interaction.")) {
    return "Visitors may think the site is broken when a control looks clickable but does nothing.";
  }
  if (problem.ruleId === "overlap") {
    const name = problem.elementAccessibleName?.trim();
    if (name) {
      return `The “${truncateQuote(name)}” control is partly hidden under another layer on Chromium emulating an iPhone 13.`;
    }
    return "An interactive control is partly hidden under another layer on Chromium emulating an iPhone 13.";
  }
  if (problem.kind === "secret") {
    return "Anyone who can view the page could copy this value and misuse it.";
  }
  if (problem.kind === "console") {
    return "Console errors often mean something on the page failed to run, which can break forms or navigation.";
  }
  if (problem.kind === "request") {
    return "Missing files can break fonts, images, or scripts that the page depends on.";
  }
  if (problem.ruleId.startsWith("human.placeholder.")) {
    return "Visitors may think the page is still in draft or that test copy went live by mistake.";
  }
  if (problem.ruleId.startsWith("human.")) {
    const desc = problem.description.trim();
    if (desc.length >= 12 && !visibleTextFailsPlainEnglishCheck(desc)) return desc;
  }
  return "This issue can confuse or block visitors on this page.";
}

export function plainFixForProblem(problem: ScanProblem): string {
  if (problem.kind === "launch") {
    switch (problem.ruleId) {
      case "launch.title.missing":
        return "Add a clear, unique <title> in the page head.";
      case "launch.meta.description.missing":
        return 'Add <meta name="description" content="..."> with a short summary of the page.';
      case "launch.canonical.missing":
        return "Add a canonical link in the head pointing at this page's live production URL.";
      case "launch.canonical.staging":
        return "Point the canonical at the live production URL, then redeploy.";
      case "launch.canonical.other_host":
        return "Point the canonical at this page's own URL on your live domain, or confirm you meant to syndicate elsewhere.";
      case "launch.preview.missing_both":
      case "launch.preview.missing_og_title":
      case "launch.preview.missing_og_image":
        return "Add og:title and og:image meta tags in the head so link previews show a headline and image.";
      case "launch.image.missing_alt":
        return 'Add alt text to meaningful images, or use alt="" for decorative ones.';
      case "launch.mixed_content.http_resource":
        return "Load scripts, styles, and images over https:// or relative URLs.";
      case "launch.mobile.missing_viewport_meta":
        return 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> in the head.';
      case "launch.mobile.horizontal_overflow":
        return "Fix CSS that forces horizontal scrolling on narrow screens, then re-check with mobile browser emulation.";
      case "launch.security.headers_advice":
        return "Ask your host or CDN to send the recommended security headers on HTML responses. This is optional hardening, not an emergency fix.";
      case "launch.page.slow_full_load":
        return "No change is required unless the page itself looks broken in a normal browser.";
      case "launch.hidden.noindex_meta_robots":
        return 'Remove noindex from the meta name="robots" tag on the live page, or narrow it to pages that should stay hidden.';
      case "launch.hidden.noindex_meta_googlebot":
        return 'Remove noindex from the meta name="googlebot" tag before launch.';
      case "launch.hidden.noindex_header":
        return "Remove noindex from the X-Robots-Tag response header on this URL.";
      case "launch.hidden.robots_site":
        return "Allow crawlers in robots.txt (or remove Disallow: /) when the site should be public.";
      case "launch.https.no_redirect":
        return "Redirect http:// to https:// at your host or CDN so visitors always land on HTTPS.";
      default:
        return "Fix the underlying cause on the page, redeploy, and run the check again.";
    }
  }
  if (problem.kind === "link") {
    return "Fix or remove the link, or update it to a URL that returns a success response.";
  }
  if (problem.kind === "console") {
    return "Open the page in Chrome DevTools, fix the script or asset error, and redeploy.";
  }
  if (problem.kind === "request") {
    return "Fix the failing URL (404, 500, or blocked resource) or remove the reference from the page.";
  }
  if (problem.kind === "contrast") {
    const fg = problem.contrastForeground?.trim();
    const bg = problem.contrastBackground?.trim();
    const minimum = problem.contrastMinimumRatio ?? 4.5;
    if (fg && bg && isHexColor(fg) && isHexColor(bg)) {
      const target = closestPassingForeground(bg, minimum) ?? "#111827";
      return `Darken or lighten the text color from ${fg} to ${target} (or darker) so contrast meets ${formatRatioOneDecimal(minimum)} to 1 on ${bg}.`;
    }
    return "Increase text and background contrast until the ratio meets WCAG guidance for this text size.";
  }
  if (problem.ruleId === "overlap") {
    return "Adjust layout, spacing, or z-index so the control stays fully visible and tappable on this viewport.";
  }
  if (problem.ruleId.startsWith("a11y.")) {
    return "Update markup so assistive tech gets the correct roles and labels for this control.";
  }
  if (problem.ruleId.startsWith("human.placeholder.")) {
    const label = problem.elementAccessibleName?.trim() || problem.element?.trim() || "the placeholder";
    return `Replace ${label} with final customer-facing copy, then run the scan again.`;
  }
  if (problem.ruleId.startsWith("human.")) {
    return "Update the page copy or markup, then run the scan again.";
  }
  return "Fix the underlying markup or styles for this element, then run the scan again.";
}

export type ScanFindingPresentation = {
  plainTitle: string;
  plainWhere: string;
  plainMeasured: string | null;
  plainExplanation: string;
  plainFix: string;
};

export function buildScanFindingPresentation(
  problem: ScanProblem,
  pageTitle: string,
  templates: { title: string; explanation: string; fix: string },
  pageUrl?: string,
): ScanFindingPresentation {
  const measured =
    problem.plainMeasured?.trim() || plainMeasuredForProblem(problem, pageUrl);
  return {
    plainTitle: sanitizeVisibleText(plainTitleForProblem(problem, pageTitle), templates.title),
    plainWhere: sanitizeVisibleText(plainWhereForProblem(problem, pageTitle, pageUrl), templates.title),
    plainMeasured: measured ? sanitizeVisibleText(measured, templates.title) : null,
    plainExplanation: sanitizeVisibleText(plainExplanationForProblem(problem), templates.explanation),
    plainFix: sanitizeVisibleText(plainFixForProblem(problem), templates.fix),
  };
}

export function templateForRule(problem: ScanProblem): { title: string; explanation: string; fix: string } {
  const kind = problem.kind;
  if (kind === "contrast") {
    return {
      title: "Text is too faint to read",
      explanation: "Contrast is too low for visitors to read this text comfortably.",
      fix: "Raise contrast between the text and its background.",
    };
  }
  if (problem.ruleId === "overlap") {
    return {
      title: "A control is covered on this screen",
      explanation: "Part of the page is hidden under another layer on this screen size.",
      fix: "Adjust layout so the control stays visible and tappable.",
    };
  }
  if (problem.ruleId.startsWith("interaction.")) {
    return {
      title: "A button did not work when clicked",
      explanation: "Visitors may think the site is broken when a control does not respond.",
      fix: "Fix the click handler or destination for this control.",
    };
  }
  return {
    title: "Quality issue on this page",
    explanation: plainExplanationForProblem(problem),
    fix: plainFixForProblem(problem),
  };
}

export function calibratePublicScanSeverity(problem: ScanProblem): Severity {
  const rule = problem.ruleId.toLowerCase();
  const isMainControl =
    problem.elementRole === "button" ||
    problem.elementRole === "link" ||
    (problem.elementAccessibleName?.trim().length ?? 0) > 0;
  if (problem.kind === "contrast" || rule.startsWith("a11y.")) {
    if (!isMainControl && (problem.severity === "critical" || problem.severity === "high")) {
      return "medium";
    }
    if (rule.startsWith("a11y.") && problem.severity === "critical") return "medium";
  }
  if (problem.ruleId === "overlap" && problem.severity === "high") {
    return "medium";
  }
  return problem.severity;
}