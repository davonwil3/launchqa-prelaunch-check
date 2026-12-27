/** Substring present in desktop, phone, and journey browser user agents. */
export const LAUNCHQA_SCAN_USER_AGENT_LABEL = "LaunchQA-scan";

export const PUBLIC_SCAN_RUN_SCOPE_TITLE = "What this run did and didn't touch";

/** Wording verified against apps/browser-runner scan.ts (GET/HEAD only, submit cancelled, no login). */
export const PUBLIC_SCAN_RUN_SCOPE_LINES = [
  "This was a read-only public scan.",
  "It opened pages in a browser and only sent GET and HEAD requests. Other requests were blocked.",
  "Form submits were cancelled in the page.",
  "It did not sign in, so pages behind login were not checked.",
] as const;

/** Free pre-launch check: forms are read from captured HTML only, never submitted. */
export const FREE_PRELAUNCH_RUN_SCOPE_LINES = [
  "This was a read-only public check.",
  "It opened pages in a browser and only sent GET and HEAD requests. Other requests were blocked.",
  "Contact forms in the HTML were reviewed for setup problems; nothing was submitted and no test message was sent.",
  "Form submits were cancelled in the page.",
  "It did not sign in, so pages behind login were not checked.",
] as const;

export const ANALYTICS_USER_AGENT_NOTE =
  "LaunchQA's visits identify themselves with LaunchQA-scan in the browser user agent, so you can filter them out of analytics.";

/** Logged-in scan behaviour (for documentation/tests; no separate client report today). */
export const LOGGED_IN_SCAN_RUN_SCOPE_LINES = [
  "This was a logged-in scan with test accounts you approved.",
  "It opened pages and only sent GET and HEAD requests. Other requests were blocked.",
  "Form submits were cancelled in the page.",
  "It skipped logout, sign-out, delete, and unsubscribe pages, plus any URLs on your skip list.",
] as const;

/** Journey behaviour (for documentation/tests; no separate client report today). */
export const JOURNEY_RUN_SCOPE_LINES = [
  "This ran an approved journey workflow step by step.",
  "Steps could navigate, click, and fill fields as defined in that journey.",
  "It is not limited to read-only page views.",
] as const;

export function formatReportStartTimestamp(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const date = new Date(ms);
  const day = date.toISOString().slice(0, 10);
  const time = date.toISOString().slice(11, 16);
  return `${day}, ${time} UTC`;
}

/** When the user started on a path other than the site home, show the exact URL. */
export function runStartedFromUrl(startUrl: string, origin: string): string | null {
  try {
    const start = new URL(startUrl);
    const site = new URL(origin);
    if (start.origin !== site.origin) return startUrl;
    const path = start.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return null;
    return startUrl;
  } catch {
    return null;
  }
}

export type ReportTrustSnapshot = {
  runScopeTitle: typeof PUBLIC_SCAN_RUN_SCOPE_TITLE;
  runScopeLines: readonly string[];
  analyticsUserAgentNote: string;
  scannedAtLabel: string;
  runStartedFromUrl: string | null;
};

export function publicScanReportTrust(input: {
  scannedAt: string;
  startUrl: string;
  origin: string;
}): ReportTrustSnapshot {
  return {
    runScopeTitle: PUBLIC_SCAN_RUN_SCOPE_TITLE,
    runScopeLines: PUBLIC_SCAN_RUN_SCOPE_LINES,
    analyticsUserAgentNote: ANALYTICS_USER_AGENT_NOTE,
    scannedAtLabel: formatReportStartTimestamp(input.scannedAt) ?? input.scannedAt.slice(0, 10),
    runStartedFromUrl: runStartedFromUrl(input.startUrl, input.origin),
  };
}

export function freePrelaunchReportTrust(input: {
  scannedAt: string;
  startUrl: string;
  origin: string;
}): ReportTrustSnapshot {
  return {
    runScopeTitle: PUBLIC_SCAN_RUN_SCOPE_TITLE,
    runScopeLines: FREE_PRELAUNCH_RUN_SCOPE_LINES,
    analyticsUserAgentNote: ANALYTICS_USER_AGENT_NOTE,
    scannedAtLabel: formatReportStartTimestamp(input.scannedAt) ?? input.scannedAt.slice(0, 10),
    runStartedFromUrl: runStartedFromUrl(input.startUrl, input.origin),
  };
}