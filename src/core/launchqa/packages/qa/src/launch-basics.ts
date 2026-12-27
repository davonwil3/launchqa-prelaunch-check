import { pathDisallowedForAllAgents } from "./contact-form/robots-txt";
import { isAuthOrAccountPage } from "./launch-auth-pages";
import type { CapturePageHead, PublicPageCapture } from "../../contracts/src/scan";
import type { Severity } from "./state";
import { findingFingerprint } from "./fingerprint";
import { hostLooksLikePreviewOrStaging, isSameSiteHost, normalizeHostname } from "./preview-host";
import { PUBLIC_SCAN_SLOW_FULL_LOAD_ADVISORY } from "./public-scan-page-load";
import { legacyMissingSecurityHeaderLabels } from "./check-engines/security-headers";

export type LaunchProblem = {
  id: string;
  description: string;
  severity: Severity;
  viewport: string | null;
  screenshot: string | null;
  ruleId: string;
  element: string | null;
  fingerprint: string;
};

export type LaunchHeadFacts = CapturePageHead;

export type LaunchSiteCheckInput = {
  origin: string;
  robotsText: string;
  tlsValidTo: string | null;
  httpRedirect: HttpRedirectCheck | null;
};

export type HttpRedirectCheck =
  | { status: "pass" }
  | { status: "fail" }
  | { status: "not_checked"; reason: string };

export type LaunchBasicsSnapshot = {
  siteProblems: LaunchProblem[];
  notChecked: string[];
};

function directiveBlocksIndex(content: string): boolean {
  const normalized = content.toLowerCase();
  return /(?:^|[,\s])(?:noindex|none)(?:[,\s]|$)/.test(normalized);
}

function headerNoindex(value: string | null | undefined): boolean {
  if (!value) return false;
  return directiveBlocksIndex(value);
}

function metaContent(html: string, name: string): string | null {
  const target = name.toLowerCase();
  const re = /<meta\s+([^>]*?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? "";
    const nameMatch = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!nameMatch || nameMatch[1]!.toLowerCase() !== target) continue;
    const contentMatch = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(attrs);
    return contentMatch ? contentMatch[1]! : "";
  }
  return null;
}

function metaProperty(html: string, property: string): string | null {
  const target = property.toLowerCase();
  const re = /<meta\s+([^>]*?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? "";
    const propMatch = /\bproperty\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!propMatch || propMatch[1]!.toLowerCase() !== target) continue;
    const contentMatch = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(attrs);
    return contentMatch ? contentMatch[1]! : null;
  }
  return null;
}

function documentTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? match[1]!.replace(/\s+/g, " ").trim() : "";
}

function linkCanonicalHref(html: string): string | null {
  const re = /<link\s+([^>]*?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? "";
    const relMatch = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!relMatch) continue;
    const rel = relMatch[1]!.toLowerCase().split(/\s+/);
    if (!rel.includes("canonical")) continue;
    const hrefMatch = /\bhref\s*=\s*["']([^"']*)["']/i.exec(attrs);
    if (!hrefMatch) return "";
    return hrefMatch[1]!.trim();
  }
  return null;
}

function resolveCanonicalTarget(pageUrl: string, href: string): URL | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed, pageUrl);
  } catch {
    return null;
  }
}

/** Derive head facts from desktop HTML (runner may also set xRobotsTag from the response header). */
export function headFactsFromHtml(html: string, xRobotsTag: string | null): LaunchHeadFacts {
  return {
    title: documentTitle(html),
    metaDescription: metaContent(html, "description"),
    canonicalHref: linkCanonicalHref(html),
    viewportMeta: metaContent(html, "viewport"),
    ogTitle: metaProperty(html, "og:title"),
    ogImage: metaProperty(html, "og:image"),
    robotsMeta: metaContent(html, "robots"),
    googlebotMeta: metaContent(html, "googlebot"),
    xRobotsTag,
  };
}

function daysUntilCertExpiry(validTo: string, now = Date.now()): number | null {
  const parsed = Date.parse(validTo);
  if (Number.isNaN(parsed)) return null;
  return Math.floor((parsed - now) / 86_400_000);
}

export function launchSiteProblems(input: LaunchSiteCheckInput, now = Date.now()): LaunchBasicsSnapshot {
  const problems: LaunchProblem[] = [];
  const notChecked: string[] = [];
  const routePattern = "/";

  if (pathDisallowedForAllAgents(input.robotsText, "/")) {
    problems.push({
      id: "launch-site-robots",
      description:
        "robots.txt disallows the whole site for all crawlers (Disallow: /). Staging sites are often hidden on purpose, but remove this before launch if the site should appear in search.",
      severity: "medium",
      viewport: null,
      screenshot: null,
      ruleId: "launch.hidden.robots_site",
      element: "robots.txt",
      fingerprint: findingFingerprint({
        kind: "launch",
        routePattern,
        ruleId: "launch.hidden.robots_site",
        element: "robots.txt",
        message: input.origin,
      }),
    });
  }

  if (input.httpRedirect) {
    if (input.httpRedirect.status === "fail") {
      problems.push({
        id: "launch-site-https",
        description:
          "http:// serves a response without redirecting visitors to https://. Browsers may still reach the site over http unless you redirect at the host or edge.",
        severity: "high",
        viewport: null,
        screenshot: null,
        ruleId: "launch.https.no_redirect",
        element: "http://",
        fingerprint: findingFingerprint({
          kind: "launch",
          routePattern,
          ruleId: "launch.https.no_redirect",
          element: "http://",
          message: input.origin,
        }),
      });
    } else if (input.httpRedirect.status === "not_checked") {
      notChecked.push(`HTTP to HTTPS redirect: ${input.httpRedirect.reason}`);
    }
  }

  if (input.tlsValidTo) {
    const days = daysUntilCertExpiry(input.tlsValidTo, now);
    if (days != null) {
      const dateLabel = new Date(input.tlsValidTo).toISOString().slice(0, 10);
      if (days < 0) {
        problems.push({
          id: "launch-site-tls",
          description: `The TLS certificate expired on ${dateLabel}. Visitors will see browser warnings until it is renewed.`,
          severity: "high",
          viewport: null,
          screenshot: null,
          ruleId: "launch.tls.expiry",
          element: dateLabel,
          fingerprint: findingFingerprint({
            kind: "launch",
            routePattern,
            ruleId: "launch.tls.expiry",
            element: "expired",
            message: input.origin,
          }),
        });
      } else if (days <= 14) {
        problems.push({
          id: "launch-site-tls",
          description: `The TLS certificate expires on ${dateLabel}. Renew it before launch.`,
          severity: "high",
          viewport: null,
          screenshot: null,
          ruleId: "launch.tls.expiry",
          element: dateLabel,
          fingerprint: findingFingerprint({
            kind: "launch",
            routePattern,
            ruleId: "launch.tls.expiry",
            element: dateLabel,
            message: input.origin,
          }),
        });
      } else if (days <= 30) {
        problems.push({
          id: "launch-site-tls",
          description: `The TLS certificate expires on ${dateLabel}. Plan renewal before launch.`,
          severity: "medium",
          viewport: null,
          screenshot: null,
          ruleId: "launch.tls.expiry",
          element: dateLabel,
          fingerprint: findingFingerprint({
            kind: "launch",
            routePattern,
            ruleId: "launch.tls.expiry",
            element: dateLabel,
            message: input.origin,
          }),
        });
      }
    } else {
      notChecked.push("TLS certificate expiry: the certificate date could not be read.");
    }
  } else {
    notChecked.push("TLS certificate expiry: no HTTPS connection was available to read the certificate.");
  }

  return { siteProblems: problems, notChecked };
}

export function launchProblem(
  pageIndex: number,
  suffix: string,
  input: Omit<LaunchProblem, "id" | "fingerprint"> & { pageUrl: string },
): LaunchProblem {
  const routePattern = normalizeLaunchRoute(input.pageUrl);
  return {
    id: `p${pageIndex}-launch-${suffix}`,
    ...input,
    fingerprint: findingFingerprint({
      kind: "launch",
      routePattern,
      ruleId: input.ruleId,
      element: input.element,
      message: input.description,
    }),
  };
}

function normalizeLaunchRoute(pageUrl: string): string {
  try {
    const path = new URL(pageUrl).pathname || "/";
    return path.length > 120 ? path.slice(0, 120) : path;
  } catch {
    return "/";
  }
}

export function launchProblemsForPage(
  pageIndex: number,
  pageUrl: string,
  head: LaunchHeadFacts | null | undefined,
  desktopTitle: string,
  documentHeadersEvaluated = true,
): LaunchProblem[] {
  const problems: LaunchProblem[] = [];
  if (!head) return problems;

  const title = head.title.trim() || desktopTitle.trim();
  if (!title) {
    problems.push(
      launchProblem(pageIndex, "title", {
        pageUrl,
        description: "This page has no <title> tag (or it is empty). Search results and browser tabs need a title.",
        severity: "high",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.title.missing",
        element: "title",
      }),
    );
  }

  const skipSeoIndexingRules = isAuthOrAccountPage(pageUrl, title);

  const metaDescription = head.metaDescription?.trim() ?? "";
  if (!metaDescription) {
    problems.push(
      launchProblem(pageIndex, "meta-description", {
        pageUrl,
        description:
          'This page has no meta name="description" tag (or the content is empty). Search snippets often come from this tag.',
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.meta.description.missing",
        element: "description",
      }),
    );
  }

  const canonicalRaw = head.canonicalHref;
  if (!skipSeoIndexingRules && (canonicalRaw === null || canonicalRaw.trim() === "")) {
    problems.push(
      launchProblem(pageIndex, "canonical-missing", {
        pageUrl,
        description:
          "This page has no canonical link tag in the head. A self-referencing canonical helps search engines pick the URL you want.",
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.canonical.missing",
        element: "canonical",
      }),
    );
  } else if (canonicalRaw !== null && canonicalRaw.trim() !== "") {
    const target = resolveCanonicalTarget(pageUrl, canonicalRaw);
    if (target) {
      const pageHost = new URL(pageUrl).hostname;
      const canonHost = target.hostname;
      if (hostLooksLikePreviewOrStaging(canonHost)) {
        problems.push(
          launchProblem(pageIndex, "canonical-staging", {
            pageUrl,
            description: `The canonical tag points at a staging, preview or local address (${target.hostname}). Set it to your live production URL before launch.`,
            severity: "high",
            viewport: "Desktop",
            screenshot: null,
            ruleId: "launch.canonical.staging",
            element: target.toString().slice(0, 160),
          }),
        );
      } else if (!isSameSiteHost(canonHost, pageHost)) {
        problems.push(
          launchProblem(pageIndex, "canonical-other-host", {
            pageUrl,
            description: `The canonical tag points at another host (${normalizeHostname(canonHost)}). Unless this is syndicated content, it usually belongs on this site's own URL.`,
            severity: "medium",
            viewport: "Desktop",
            screenshot: null,
            ruleId: "launch.canonical.other_host",
            element: target.toString().slice(0, 160),
          }),
        );
      }
    }
  }

  if (!skipSeoIndexingRules && head.robotsMeta && directiveBlocksIndex(head.robotsMeta)) {
    problems.push(
      launchProblem(pageIndex, "noindex-robots", {
        pageUrl,
        description:
          'A meta name="robots" tag blocks indexing (noindex or none). Staging pages often use this on purpose; remove it before launch if the page should appear in search.',
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.hidden.noindex_meta_robots",
        element: head.robotsMeta.slice(0, 120),
      }),
    );
  }

  if (!skipSeoIndexingRules && head.googlebotMeta && directiveBlocksIndex(head.googlebotMeta)) {
    problems.push(
      launchProblem(pageIndex, "noindex-googlebot", {
        pageUrl,
        description:
          'A meta name="googlebot" tag blocks indexing (noindex or none). Remove it before launch if Google should index this page.',
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.hidden.noindex_meta_googlebot",
        element: head.googlebotMeta.slice(0, 120),
      }),
    );
  }

  if (!skipSeoIndexingRules && documentHeadersEvaluated && headerNoindex(head.xRobotsTag)) {
    problems.push(
      launchProblem(pageIndex, "noindex-header", {
        pageUrl,
        description:
          "The document response includes an X-Robots-Tag header that blocks indexing. Remove it before launch if the page should appear in search.",
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.hidden.noindex_header",
        element: (head.xRobotsTag ?? "").slice(0, 120),
      }),
    );
  }

  const ogTitle = head.ogTitle?.trim() ?? "";
  const ogImage = head.ogImage?.trim() ?? "";
  if (!ogTitle && !ogImage) {
    problems.push(
      launchProblem(pageIndex, "preview-both", {
        pageUrl,
        description:
          "This page is missing Open Graph title and image tags (og:title and og:image), so link previews may look blank in chat and social apps.",
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.preview.missing_both",
        element: "og:title, og:image",
      }),
    );
  } else if (!ogTitle) {
    problems.push(
      launchProblem(pageIndex, "preview-title", {
        pageUrl,
        description: "This page is missing an Open Graph title (og:title), so link previews may show a generic headline.",
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.preview.missing_og_title",
        element: "og:title",
      }),
    );
  } else if (!ogImage) {
    problems.push(
      launchProblem(pageIndex, "preview-image", {
        pageUrl,
        description: "This page is missing an Open Graph image (og:image), so link previews may have no thumbnail.",
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.preview.missing_og_image",
        element: "og:image",
      }),
    );
  }

  return problems;
}

const MOBILE_OVERFLOW_SLACK_PX = 8;
const MOBILE_EMULATION_LABEL = "Mobile browser emulation (iPhone 13)";

function missingSecurityHeaders(headers: Record<string, string> | undefined, https: boolean): string[] {
  return legacyMissingSecurityHeaderLabels(headers, https);
}

/** Mixed content, image alt, mobile emulation, and security header advice from runner captures. */
export function launchCaptureExtrasProblems(
  pageIndex: number,
  pageUrl: string,
  desktop: PublicPageCapture | undefined,
  mobile: PublicPageCapture | undefined,
): LaunchProblem[] {
  const problems: LaunchProblem[] = [];
  const head = desktop?.head;

  const mixed = desktop?.mixedContentUrls ?? [];
  if (mixed.length > 0) {
    const sample = mixed
      .slice(0, 2)
      .map((url) => url.replace(/^https?:\/\//, "").slice(0, 80))
      .join(", ");
    problems.push(
      launchProblem(pageIndex, "mixed-content", {
        pageUrl,
        description:
          mixed.length === 1
            ? `This HTTPS page loads an insecure http:// resource (${sample}). Browsers may block it.`
            : `This HTTPS page loads ${mixed.length} insecure http:// resources, for example ${sample}. Browsers may block them.`,
        severity: "high",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.mixed_content.http_resource",
        element: mixed[0] ?? "http-resource",
      }),
    );
  }

  const missingAlt = desktop?.imagesMissingAlt ?? [];
  if (missingAlt.length > 0) {
    const sample = missingAlt[0]?.src?.replace(/^https?:\/\//, "").slice(0, 80) ?? "an image";
    problems.push(
      launchProblem(pageIndex, "image-alt", {
        pageUrl,
        description:
          missingAlt.length === 1
            ? `An image is missing alt text (${sample}). Decorative images can use alt="".`
            : `${missingAlt.length} images are missing alt text, for example ${sample}. Decorative images can use alt="".`,
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.image.missing_alt",
        element: sample,
      }),
    );
  }

  const viewportMeta = head?.viewportMeta?.trim() ?? "";
  if (mobile && !viewportMeta) {
    problems.push(
      launchProblem(pageIndex, "mobile-viewport-meta", {
        pageUrl,
        description:
          'This page has no meta name="viewport" tag. Mobile browser layouts often need width=device-width for readable text.',
        severity: "medium",
        viewport: MOBILE_EMULATION_LABEL,
        screenshot: null,
        ruleId: "launch.mobile.missing_viewport_meta",
        element: "viewport",
      }),
    );
  }

  if (desktop?.slowFullLoad) {
    problems.push(
      launchProblem(pageIndex, "slow-full-load", {
        pageUrl,
        description: PUBLIC_SCAN_SLOW_FULL_LOAD_ADVISORY,
        severity: "low",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.page.slow_full_load",
        element: null,
      }),
    );
  }

  if (mobile?.layout) {
    const overflow =
      mobile.layout.documentScrollWidth - mobile.layout.viewportInnerWidth - MOBILE_OVERFLOW_SLACK_PX;
    if (overflow > 0) {
      problems.push(
        launchProblem(pageIndex, "mobile-overflow", {
          pageUrl,
          description: `On ${MOBILE_EMULATION_LABEL}, the page is wider than the screen by about ${Math.round(overflow)}px, so visitors may need to scroll sideways.`,
          severity: "medium",
          viewport: MOBILE_EMULATION_LABEL,
          screenshot: null,
          ruleId: "launch.mobile.horizontal_overflow",
          element: `${mobile.layout.documentScrollWidth}px`,
        }),
      );
    }
  }

  try {
    const https = (desktop?.finalUrl || pageUrl).startsWith("https:");
    if (https && desktop && desktop.documentHeadersEvaluated !== false) {
      const missing = missingSecurityHeaders(desktop.responseHeaders, true);
      if (missing.length > 0) {
        problems.push(
          launchProblem(pageIndex, "security-headers", {
            pageUrl,
            description: `Security header advice: the response is missing ${missing.join(", ")}. This is setup guidance, not a confirmed vulnerability.`,
            severity: "low",
            viewport: "Desktop",
            screenshot: null,
            ruleId: "launch.security.headers_advice",
            element: missing.join("|"),
          }),
        );
      }
    }
  } catch {
    // skip
  }

  return problems;
}

export function launchDuplicateTitleProblems(
  pages: string[],
  titleByPage: Map<string, string>,
): Array<{ pageUrl: string; problem: LaunchProblem }> {
  const groups = new Map<string, string[]>();
  for (const pageUrl of pages) {
    const title = titleByPage.get(pageUrl)?.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(pageUrl);
    groups.set(key, list);
  }
  const out: Array<{ pageUrl: string; problem: LaunchProblem }> = [];
  for (const [titleKey, urls] of groups) {
    if (urls.length < 2) continue;
    const sorted = [...urls].sort();
    const anchor = sorted[0]!;
    const pageIndex = pages.indexOf(anchor);
    const displayTitle = titleByPage.get(anchor)?.trim() ?? titleKey;
    out.push({
      pageUrl: anchor,
      problem: launchProblem(pageIndex < 0 ? 0 : pageIndex, "title-dup", {
        pageUrl: anchor,
        description: `More than one scanned page shares the title "${displayTitle.slice(0, 80)}". Pages: ${sorted.map((u) => u.replace(/^https?:\/\/[^/]+/, "") || "/").join(", ")}.`,
        severity: "medium",
        viewport: "Desktop",
        screenshot: null,
        ruleId: "launch.title.duplicate",
        element: displayTitle.slice(0, 120),
      }),
    });
  }
  return out;
}

export function isLaunchSiteRuleId(ruleId: string): boolean {
  return (
    ruleId === "launch.hidden.robots_site" ||
    ruleId === "launch.https.no_redirect" ||
    ruleId === "launch.tls.expiry"
  );
}

/** When a site launch re-check could not run a prerequisite, do not report Fixed. */
export function launchSiteRecheckBlocked(
  ruleId: string,
  snapshot: LaunchBasicsSnapshot,
  robotsFetchOk: boolean,
): string | null {
  if (ruleId === "launch.hidden.robots_site" && !robotsFetchOk) {
    return "robots.txt could not be fetched for this re-check.";
  }
  for (const line of snapshot.notChecked) {
    if (ruleId === "launch.https.no_redirect" && line.startsWith("HTTP to HTTPS redirect:")) {
      return line;
    }
    if (ruleId === "launch.tls.expiry" && line.startsWith("TLS certificate expiry:")) {
      return line;
    }
  }
  return null;
}

export function siteLaunchProblemStillThere(
  siteProblems: Array<{ fingerprint: string; ruleId: string }>,
  findingFingerprint: string,
  ruleId: string,
): boolean {
  if (siteProblems.some((problem) => problem.fingerprint === findingFingerprint)) return true;
  if (!isLaunchSiteRuleId(ruleId)) return false;
  return siteProblems.some((problem) => problem.ruleId === ruleId);
}

export function severityClientLabel(severity: Severity): "needs fixing" | "worth a look" {
  return severity === "critical" || severity === "high" ? "needs fixing" : "worth a look";
}