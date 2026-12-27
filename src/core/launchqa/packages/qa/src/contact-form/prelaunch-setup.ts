import type {
  CaptureContactFormSetupSummary,
  PublicPageCapture,
} from "../../../contracts/src/scan";
import {
  analyzeContactFormSetup,
  registrableHost,
  type SetupFinding,
} from "./setup-checks";
import {
  detectEmbeddedFormIframe,
  extractMailtoAddresses,
  parseFormsFromHtml,
} from "./html-parse";

export type PrelaunchContactFormPageResult = {
  pageUrl: string;
  pageTitle: string;
  findings: SetupFinding[];
  embeddedProvider: string | null;
};

export function prelaunchTargetDomain(origin: string): string {
  try {
    return registrableHost(new URL(origin).hostname);
  } catch {
    return origin;
  }
}

function pageUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href.replace(/\/$/, "") || parsed.href;
  } catch {
    return url;
  }
}

export function looksLikeContactPageUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return /\/contact(-us)?\/?$/.test(path) || /^\/contact\//.test(path);
  } catch {
    return false;
  }
}

function contactNavTargetKeys(captures: PublicPageCapture[]): Set<string> {
  const keys = new Set<string>();
  for (const capture of captures) {
    const base = capture.finalUrl || capture.url;
    for (const link of capture.links ?? []) {
      const text = link.text.trim();
      if (!text) continue;
      if (!/^contact(\s+us)?$/i.test(text) && !/\bcontact\s+us\b/i.test(text)) continue;
      try {
        keys.add(pageUrlKey(new URL(link.href, base).href));
      } catch {
        // ignore bad href
      }
    }
  }
  return keys;
}

export function summarizeContactFormSetupForCapture(input: {
  url: string;
  finalUrl: string;
  title: string;
  documentStatus: number | null;
  pageHtml: string;
  responseHeaders?: Record<string, string>;
}): CaptureContactFormSetupSummary | null {
  const html = input.pageHtml;
  if (!html.trim()) return null;
  const embeddedProvider = detectEmbeddedFormIframe(html);
  const forms = parseFormsFromHtml(html);
  const primary = forms[0] ?? null;
  const mailtos = extractMailtoAddresses(html);
  const pageHttps = input.finalUrl.startsWith("https:");

  if (!primary && !embeddedProvider) {
    if (mailtos.length > 0) {
      return {
        findings: [
          {
            id: "mailto_only",
            severity: "info",
            title: "No contact form on this page",
            explanation: `No contact form on this page. It lists email addresses instead: ${mailtos.join(", ")}.`,
            fix: "If you intended a web form, add one on this page or link visitors to the page that has it.",
            evidence: mailtos.join(", "),
          },
        ],
        embeddedProvider: null,
        htmlFormPresent: false,
        mailtoPresent: true,
      };
    }
    return null;
  }

  const analyzed = analyzeContactFormSetup({
    pageFinalUrl: input.finalUrl,
    pageStatus: input.documentStatus ?? 0,
    pageHtml: html,
    pageHttps,
    responseHeaders: input.responseHeaders,
    form: primary,
    embeddedProvider,
  });

  const findings = [...analyzed.findings];
  if (embeddedProvider && !primary) {
    findings.unshift({
      id: "embedded_form",
      severity: "info",
      title: "Embedded contact form",
      explanation: `This page uses a ${embeddedProvider} form in an iframe. Field names and the submit target could not be read from the HTML.`,
      fix: "Open the form in your provider's dashboard and confirm the notification email and fields there.",
      evidence: null,
    });
  }

  const actionable = findings.filter((f) => f.severity === "problem" || f.severity === "warning");
  if (actionable.length === 0 && !primary && !embeddedProvider) return null;

  return {
    findings,
    embeddedProvider: embeddedProvider ?? null,
    htmlFormPresent: !!primary,
    mailtoPresent: mailtos.length > 0,
  };
}

function resultFromSummary(
  capture: PublicPageCapture,
  summary: CaptureContactFormSetupSummary,
): PrelaunchContactFormPageResult | null {
  const actionable = summary.findings.filter((f) => f.severity === "problem" || f.severity === "warning");
  if (
    actionable.length === 0 &&
    !summary.htmlFormPresent &&
    !summary.embeddedProvider &&
    !summary.mailtoPresent
  ) {
    return null;
  }
  return {
    pageUrl: capture.url,
    pageTitle: capture.title,
    findings: summary.findings,
    embeddedProvider: summary.embeddedProvider,
  };
}

export function contactFormSetupForCapture(capture: PublicPageCapture): PrelaunchContactFormPageResult | null {
  if (capture.contactFormSetup) {
    return resultFromSummary(capture, capture.contactFormSetup);
  }
  const html = capture.pageHtml ?? "";
  if (!html.trim()) return null;
  const summary = summarizeContactFormSetupForCapture({
    url: capture.url,
    finalUrl: capture.finalUrl,
    title: capture.title,
    documentStatus: capture.documentStatus,
    pageHtml: html,
    responseHeaders: capture.responseHeaders,
  });
  if (!summary) return null;
  return resultFromSummary(capture, summary);
}

function formMissingFinding(): SetupFinding {
  return {
    id: "form_missing",
    severity: "warning",
    title: "No contact form found in the HTML",
    explanation:
      "This looks like a contact page, but there is no form in the HTML the server returned. Some forms are added by JavaScript after load, or live inside an iframe from a form provider.",
    fix: "Open the live page in a browser and confirm a form is visible, or point this check at the exact URL that serves the form HTML.",
    evidence: null,
  };
}

/** Desktop captures only; adds form_missing at most once when the site signals a contact page. */
export function prelaunchContactFormPagesFromCaptures(input: {
  captures: PublicPageCapture[];
  pagesScanned: string[];
}): PrelaunchContactFormPageResult[] {
  const scannedKeys = new Set(input.pagesScanned.map(pageUrlKey));
  const desktop = input.captures.filter((c) => c.viewport.label === "desktop");
  const pages: PrelaunchContactFormPageResult[] = [];

  for (const capture of desktop) {
    if (!scannedKeys.has(pageUrlKey(capture.url)) && !scannedKeys.has(pageUrlKey(capture.finalUrl))) {
      continue;
    }
    const result = contactFormSetupForCapture(capture);
    if (result) pages.push(result);
  }

  const byKey = new Map<string, PublicPageCapture>();
  for (const capture of desktop) {
    byKey.set(pageUrlKey(capture.url), capture);
    byKey.set(pageUrlKey(capture.finalUrl), capture);
  }

  const promisingKeys = new Set<string>();
  for (const capture of desktop) {
    const key = pageUrlKey(capture.finalUrl);
    if (scannedKeys.has(key) && looksLikeContactPageUrl(capture.finalUrl)) {
      promisingKeys.add(key);
    }
  }
  for (const key of contactNavTargetKeys(desktop)) {
    if (scannedKeys.has(key)) promisingKeys.add(key);
  }

  const alreadyMissing = pages.some((p) => p.findings.some((f) => f.id === "form_missing"));
  if (alreadyMissing) return pages;

  for (const key of promisingKeys) {
    const capture = byKey.get(key);
    if (!capture) continue;
    const summary =
      capture.contactFormSetup ??
      summarizeContactFormSetupForCapture({
        url: capture.url,
        finalUrl: capture.finalUrl,
        title: capture.title,
        documentStatus: capture.documentStatus,
        pageHtml: capture.pageHtml ?? "",
        responseHeaders: capture.responseHeaders,
      });
    if (!summary) {
      const page = pages.find((p) => pageUrlKey(p.pageUrl) === key);
      if (!page) {
        pages.push({
          pageUrl: capture.url,
          pageTitle: capture.title,
          findings: [formMissingFinding()],
          embeddedProvider: null,
        });
      } else if (!page.findings.some((f) => f.id === "form_missing")) {
        page.findings.push(formMissingFinding());
      }
      break;
    }
    if (summary.htmlFormPresent || summary.embeddedProvider || summary.mailtoPresent) continue;
    const page = pages.find((p) => pageUrlKey(p.pageUrl) === key);
    if (!page) {
      pages.push({
        pageUrl: capture.url,
        pageTitle: capture.title,
        findings: [formMissingFinding()],
        embeddedProvider: null,
      });
    } else if (!page.findings.some((f) => f.id === "form_missing")) {
      page.findings.push(formMissingFinding());
    }
    break;
  }

  return pages;
}