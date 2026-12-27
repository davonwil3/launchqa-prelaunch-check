export const PUBLIC_SCAN_PAGE_LOAD_FAILURE = "The page did not load." as const;

export const PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE =
  "The screenshot for this page took too long to capture." as const;

export const PUBLIC_SCAN_SLOW_FULL_LOAD_ADVISORY =
  "The main page content loaded, but background requests were still finishing. That is common with analytics and is not treated as a load failure." as const;

const MIN_NONTRIVIAL_HTML_BYTES = 120;

export function publicScanDocumentOk(status: number | null): boolean {
  return status != null && status >= 200 && status < 400;
}

/** Title is not merely the page URL or path shown when document.title is empty. */
export function publicScanMeaningfulTitle(title: string, pageUrl: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(pageUrl);
    const path = parsed.pathname || "/";
    const candidates = new Set([
      parsed.href,
      parsed.href.replace(/\/$/, ""),
      path,
      `${parsed.hostname}${path}`,
      `${parsed.host}${path}`,
    ]);
    if (candidates.has(trimmed) || candidates.has(trimmed.replace(/\/$/, ""))) return false;
  } catch {
    // keep trimmed as meaningful if non-empty
  }
  return true;
}

/** Content visible in the DOM at capture time (does not require the full load event). */
export function publicScanHasDocumentDom(input: {
  title: string;
  pageUrl: string;
  pageHtmlLength: number;
  bodyTextLength?: number;
}): boolean {
  if (input.pageHtmlLength >= MIN_NONTRIVIAL_HTML_BYTES) return true;
  if (publicScanMeaningfulTitle(input.title, input.pageUrl)) return true;
  if ((input.bodyTextLength ?? 0) >= 40) return true;
  return false;
}

/** Report a load failure only with HTTP document errors, navigation failure, or an empty DOM. */
export function publicScanPageLoadShouldReport(input: {
  documentStatus: number | null;
  navigationFailed: boolean;
  hardNavigationError?: boolean;
  title: string;
  pageUrl: string;
  pageHtmlLength: number;
  bodyTextLength?: number;
  hasMeaningfulScreenshot?: boolean;
}): boolean {
  const dom = publicScanHasDocumentDom({
    title: input.title,
    pageUrl: input.pageUrl,
    pageHtmlLength: input.pageHtmlLength,
    bodyTextLength: input.bodyTextLength,
  });
  const documentArrived = input.documentStatus != null && publicScanDocumentOk(input.documentStatus);
  const documentProvesLoad = documentArrived && dom;

  if (input.documentStatus != null && !publicScanDocumentOk(input.documentStatus)) return true;

  if (input.hardNavigationError) {
    return !documentProvesLoad;
  }

  if (documentProvesLoad) return false;

  if (documentArrived && !dom) return true;

  if (input.navigationFailed && !documentProvesLoad) return true;

  if (dom) return false;

  if (input.navigationFailed) return true;
  return true;
}

/** @deprecated Use {@link publicScanPageLoadShouldReport} after content is collected. */
export function publicScanPageLoadFailed(input: {
  domContentLoaded: boolean;
  documentStatus: number | null;
}): boolean {
  if (!input.domContentLoaded) return true;
  return !publicScanDocumentOk(input.documentStatus);
}

export function publicScanPageLoadFailureShouldClear(input: {
  documentStatus: number | null;
  title: string;
  pageUrl: string;
  pageHtmlLength: number;
  hasScreenshot: boolean;
  bodyTextLength?: number;
}): boolean {
  return !publicScanPageLoadShouldReport({
    documentStatus: input.documentStatus,
    navigationFailed: false,
    title: input.title,
    pageUrl: input.pageUrl,
    pageHtmlLength: input.pageHtmlLength,
    bodyTextLength: input.bodyTextLength,
  });
}