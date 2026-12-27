/** True when the tab has left about:blank and received a real document URL. */
export function publicScanPageUrlLooksCommitted(currentUrl: string): boolean {
  const trimmed = currentUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "about:") return false;
    if (parsed.protocol === "chrome-error:" || parsed.protocol === "chrome:") return false;
    return true;
  } catch {
    return false;
  }
}

/** True when the committed document navigated to a different site origin. */
export function publicScanRedirectedAwayFromSite(pageUrl: string, finalUrl: string): boolean {
  if (!publicScanPageUrlLooksCommitted(finalUrl)) return false;
  try {
    return new URL(finalUrl).origin !== new URL(pageUrl).origin;
  } catch {
    return false;
  }
}

/** Prefer the tab URL after redirects over an intermediate document response URL. */
export function publicScanResolveFinalUrl(
  pageUrl: string,
  documentResponseUrl: string | null,
  liveUrl: string,
): string {
  const liveCommitted = publicScanPageUrlLooksCommitted(liveUrl) ? liveUrl : null;
  const docCommitted =
    documentResponseUrl && publicScanPageUrlLooksCommitted(documentResponseUrl)
      ? documentResponseUrl
      : null;

  if (liveCommitted && docCommitted) {
    try {
      if (new URL(liveCommitted).href !== new URL(docCommitted).href) {
        return liveCommitted;
      }
    } catch {
      return liveCommitted;
    }
  }
  if (liveCommitted) return liveCommitted;
  if (docCommitted) return docCommitted;
  return pageUrl;
}

export function publicScanDocumentResponseMatchesPage(documentUrl: string, pageUrl: string): boolean {
  try {
    const doc = new URL(documentUrl);
    const page = new URL(pageUrl);
    if (doc.origin !== page.origin) return false;
    const docPath = doc.pathname.replace(/\/$/, "") || "/";
    const pagePath = page.pathname.replace(/\/$/, "") || "/";
    return docPath === pagePath || doc.href === page.href || doc.href.replace(/\/$/, "") === page.href.replace(/\/$/, "");
  } catch {
    return false;
  }
}