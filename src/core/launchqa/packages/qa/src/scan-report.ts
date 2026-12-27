import { randomUUID } from "node:crypto";
import { appendActivity } from "./knowledge";
import { FINDING_RECORDING_PREFIX } from "./finding-recordings";
import { isPublicSiteScanFinding } from "./public-scan-findings";
import type { IdSource } from "./ids";
import { normalizeRoute } from "./fingerprint";
import { looksLikeCssSelector, plainScanDescription } from "./finding-element-label";
import { viewportSizeForHighlight } from "./finding-ticket";
import { completedPublicScansForSite } from "./public-scan-history";
import { scanRegressionSummary, type ScanFindingRegressionStatus } from "./scan-regression-memory";
import { sanitizeUntrusted } from "./advanced";
import { reportBrandingFooter, reportBrandingNameForNewReport } from "./report-branding";
import { publicScanReportTrust, type ReportTrustSnapshot } from "./report-trust";
import type {
  PublicScanRunRecord,
  QaState,
  ReportSnapshot,
  Severity,
} from "./state";
import type { DomainFailure } from "./advanced";

export const PUBLIC_SCAN_REPORT_APPLICATION_ID = "public-site-scan";
export const SCAN_REPORT_SCREENSHOT_PREFIX = "lqrshot:";

export {
  SCAN_PROBLEM_SIGNOFF_ID_PREFIX,
  enrichScanBodySignoffIds,
  scanProblemSignoffId,
} from "./scan-problem-signoff";
import { enrichScanBodySignoffIds, scanProblemSignoffId } from "./scan-problem-signoff";

const STANDING_NOT_TESTED = [
  "No login or authenticated areas were checked.",
  "No forms were submitted.",
  "Libraries were not checked for known security holes. That check reads the app's library list from its connected GitHub repo.",
  "Other security checks (headers, CSRF) were not run in public scan mode.",
] as const;

const CHECKS_PERFORMED = [
  "Layout and horizontal overflow",
  "Text contrast",
  "Browser console errors",
  "Failed network requests",
  "Broken same-site links",
  "Exposed secret keys in public HTML and JavaScript",
  "Hidden from Google (robots.txt and page indexing signals)",
  "Page titles and Open Graph link previews",
  "HTTP to HTTPS redirect",
  "TLS certificate expiry",
] as const;

export type ScanReportClientLabel = "needs fixing" | "worth a look";

export type ScanReportProblemSnapshot = {
  fingerprint: string;
  findingId?: string | null;
  kind: PublicScanRunRecord["pages"][number]["problems"][number]["kind"];
  description: string;
  clientLabel: ScanReportClientLabel;
  viewport: string | null;
  screenshotRef: string | null;
  highlightRegion?: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
  } | null;
  regressionStatus?: ScanFindingRegressionStatus;
};

export type ScanReportPageSnapshot = {
  url: string;
  title: string;
  routePattern: string;
  passed: boolean;
  rechecked: boolean;
  problems: ScanReportProblemSnapshot[];
};

export type ScanReportChanges = {
  kind: "first" | "delta";
  newCount: number;
  fixedCount: number;
  stillOpenCount: number;
  cameBackCount?: number;
  newFingerprints: string[];
  fixedFingerprints: string[];
  stillOpenFingerprints: string[];
  notRecheckedFingerprints: string[];
  cameBackFingerprints?: string[];
};

export type ScanReportNotTested = {
  overLimitPageCount: number;
  robotsSkippedUrls: string[];
  standingLimits: string[];
};

export type ScanReportBody = {
  scanId: string;
  siteUrl: string;
  origin: string;
  scannedAt: string;
  scopeLine: string;
  pagesChecked?: number;
  pagesPlanned?: number;
  coverageNote?: string | null;
  summaryLine: string;
  pages: ScanReportPageSnapshot[];
  checksPerformed: string[];
  notTested: ScanReportNotTested;
  changes: ScanReportChanges;
  /** Present on reports created after the report-trust release; omitted on older snapshots. */
  trust?: ReportTrustSnapshot;
};

export type ScanReportScreenshotBytes = {
  id: string;
  reportId: string;
  fingerprint: string;
  bytes: Buffer;
};

export function clientLabelForSeverity(severity: Severity): ScanReportClientLabel {
  return severity === "critical" || severity === "high" ? "needs fixing" : "worth a look";
}

export type SharedScanReportProblem = Omit<ScanReportProblemSnapshot, "screenshotRef"> & {
  screenshotUrl: string | null;
};

export type SharedScanReportPage = Omit<ScanReportPageSnapshot, "problems"> & {
  problems: SharedScanReportProblem[];
};

/** Client-safe scan payload for a share link (no raw image bytes or internal ids). */
export type SharedScanReportView = Omit<ScanReportBody, "scanId" | "pages"> & {
  pages: SharedScanReportPage[];
};

export function sharedScanReportView(
  scan: ScanReportBody,
  shareToken: string,
  options?: { liveScan?: PublicScanRunRecord },
): SharedScanReportView {
  const token = encodeURIComponent(shareToken);
  const screenshotUrlFor = (problem: ScanReportProblemSnapshot) => {
    const hasStored = Boolean(problem.screenshotRef);
    const hasLive =
      options?.liveScan &&
      publicScanProblemScreenshotRef(options.liveScan, problem.fingerprint);
    if (!hasStored && !hasLive) return null;
    return `/api/v1/report-shares/${token}/screenshots/${encodeURIComponent(problem.fingerprint)}`;
  };
  const enrichedScan = enrichScanBodySignoffIds(scan);
  const { scanId: _drop, pages: enrichedPages, ...enrichedRest } = enrichedScan;
  const pages: SharedScanReportPage[] = enrichedPages.map((page) => {
    const { problems, ...pageRest } = page;
    return {
      ...pageRest,
      problems: problems.map((problem) => {
        const { screenshotRef, ...problemRest } = problem;
        return {
          ...problemRest,
          screenshotUrl: screenshotUrlFor(problem),
        };
      }),
    };
  });
  return {
    ...enrichedRest,
    pages,
  };
}

function fingerprintSet(scan: PublicScanRunRecord): Set<string> {
  const set = new Set<string>();
  for (const problem of scan.launchBasics?.siteProblems ?? []) {
    if (problem.fingerprint) set.add(problem.fingerprint);
  }
  for (const page of scan.pages) {
    for (const problem of page.problems) {
      if (problem.fingerprint) set.add(problem.fingerprint);
    }
  }
  return set;
}

function routePatternsChecked(scan: PublicScanRunRecord): Set<string> {
  return new Set(scan.pages.map((page) => normalizeRoute(page.url)));
}

export function comparePublicScans(
  previous: PublicScanRunRecord,
  current: PublicScanRunRecord,
): ScanReportChanges {
  const recheckedRoutes = new Set(current.confirmRecheckedRoutePatterns ?? []);
  const prevRoutes = routePatternsChecked(previous);
  const currentRoutes = routePatternsChecked(current);
  const prevFingerprints = fingerprintSet(previous);
  const currentFingerprints = fingerprintSet(current);

  const stillOpen: string[] = [];
  const fixed: string[] = [];
  const notRecheckedCarry: string[] = [];

  for (const fp of prevFingerprints) {
    if (currentFingerprints.has(fp)) {
      stillOpen.push(fp);
      continue;
    }
    const prevPage = previous.pages.find((page) => page.problems.some((p) => p.fingerprint === fp));
    const route = prevPage ? normalizeRoute(prevPage.url) : null;
    if (route && currentRoutes.has(route) && recheckedRoutes.has(route)) {
      fixed.push(fp);
    } else {
      notRecheckedCarry.push(fp);
    }
  }

  const novel = [...currentFingerprints].filter((fp) => !prevFingerprints.has(fp));

  return {
    kind: "delta",
    newCount: novel.length,
    fixedCount: fixed.length,
    stillOpenCount: stillOpen.length,
    newFingerprints: novel,
    fixedFingerprints: fixed,
    stillOpenFingerprints: stillOpen,
    notRecheckedFingerprints: notRecheckedCarry,
  };
}

export function publicScanProblemScreenshotRef(
  scan: PublicScanRunRecord,
  fingerprint: string,
): string | null {
  const site = scan.launchBasics?.siteProblems ?? [];
  for (const problem of site) {
    if (problem.fingerprint === fingerprint) return problem.screenshot;
  }
  for (const page of scan.pages) {
    for (const problem of page.problems) {
      if (problem.fingerprint === fingerprint) return problem.screenshot;
    }
  }
  return null;
}

export function jpegBytesFromScreenshotRef(
  value: string | null,
  resolveLqshot: (id: string) => string | null = () => null,
): Buffer | null {
  return decodeScreenshotRef(value, resolveLqshot);
}

export const FIRST_SCAN_REPORT_CHANGES: ScanReportChanges = {
  kind: "first",
  newCount: 0,
  fixedCount: 0,
  stillOpenCount: 0,
  newFingerprints: [],
  fixedFingerprints: [],
  stillOpenFingerprints: [],
  notRecheckedFingerprints: [],
};

function immediatePriorScan(
  scansNewestFirst: PublicScanRunRecord[],
  current: PublicScanRunRecord,
): PublicScanRunRecord | null {
  return (
    scansNewestFirst.find((run) => run.id !== current.id && run.createdAt < current.createdAt) ?? null
  );
}

/** Same regression memory as the scan results page (counts + per-fingerprint status). */
export function scanReportChangesForRun(
  scansNewestFirst: PublicScanRunRecord[],
  current: PublicScanRunRecord,
): { changes: ScanReportChanges; statusesByFingerprint: Record<string, ScanFindingRegressionStatus> } {
  const summary = scanRegressionSummary(scansNewestFirst, current);
  if (summary.kind === "first") {
    return { changes: FIRST_SCAN_REPORT_CHANGES, statusesByFingerprint: summary.statusesByFingerprint };
  }
  const previous = immediatePriorScan(scansNewestFirst, current);
  const delta = previous
    ? comparePublicScans(previous, current)
    : {
        kind: "delta" as const,
        newCount: 0,
        fixedCount: 0,
        stillOpenCount: 0,
        newFingerprints: [] as string[],
        fixedFingerprints: [] as string[],
        stillOpenFingerprints: [] as string[],
        notRecheckedFingerprints: [] as string[],
      };
  const changes: ScanReportChanges = {
    kind: "delta",
    newCount: summary.newCount,
    fixedCount: summary.fixedCount,
    stillOpenCount: summary.stillOpenCount,
    cameBackCount: summary.cameBackCount,
    newFingerprints: delta.newFingerprints.filter((fp) => summary.statusesByFingerprint[fp] === "new"),
    cameBackFingerprints: delta.newFingerprints.filter((fp) => summary.statusesByFingerprint[fp] === "came_back"),
    fixedFingerprints: delta.fixedFingerprints,
    stillOpenFingerprints: delta.stillOpenFingerprints,
    notRecheckedFingerprints: delta.notRecheckedFingerprints,
  };
  return { changes, statusesByFingerprint: summary.statusesByFingerprint };
}

function decodeScreenshotRef(value: string | null, resolveLqshot: (id: string) => string | null): Buffer | null {
  if (!value) return null;
  if (value.startsWith("lqshot:")) {
    const data = resolveLqshot(value.slice("lqshot:".length));
    return data ? decodeDataUrl(data) : null;
  }
  return decodeDataUrl(value);
}

function decodeDataUrl(value: string): Buffer | null {
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  const payload = value.slice(comma + 1).replace(/\s+/g, "");
  if (payload.length < 16 || payload.length > 2_100_000) return null;
  const bytes = Buffer.from(payload, "base64");
  if (bytes.length < 8 || bytes.length > 1_500_000) return null;
  return bytes;
}

function findingIdByFingerprintForScan(state: QaState, scanId: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const finding of state.findings) {
    const source = finding.publicScanSource;
    if (!isPublicSiteScanFinding(finding) || !source || source.provisional) continue;
    if (source.scanId !== scanId) continue;
    map.set(finding.fingerprint, finding.id);
  }
  return map;
}

export function buildScanReportBody(input: {
  scan: PublicScanRunRecord;
  changes: ScanReportChanges;
  regressionStatuses?: Record<string, ScanFindingRegressionStatus>;
  resolveLqshot?: (id: string) => string | null;
  reportId: string;
  screenshots: ScanReportScreenshotBytes[];
  findingIdByFingerprint?: Map<string, string>;
}): ScanReportBody {
  const resolve = input.resolveLqshot ?? (() => null);
  const recheckedRoutes = routePatternsChecked(input.scan);
  const changes = input.changes;
  const regressionStatuses = input.regressionStatuses ?? {};
  const findingIdByFingerprint = input.findingIdByFingerprint ?? new Map<string, string>();

  const siteLaunchCount = input.scan.launchBasics?.siteProblems.length ?? 0;
  const problemCount =
    siteLaunchCount + input.scan.pages.reduce((sum, page) => sum + page.problems.length, 0);
  const summaryLine =
    problemCount === 0
      ? `Checked ${input.scan.pagesChecked} page${input.scan.pagesChecked === 1 ? "" : "s"} on desktop and mobile. No problems found in what was checked.`
      : `Checked ${input.scan.pagesChecked} page${input.scan.pagesChecked === 1 ? "" : "s"} on desktop and mobile. ${problemCount} problem${problemCount === 1 ? "" : "s"} found${
          changes.kind === "delta" && changes.fixedCount > 0 ? `, ${changes.fixedCount} fixed since last scan` : ""
        }.`;

  const mapProblems = (problems: PublicScanRunRecord["pages"][number]["problems"]): ScanReportProblemSnapshot[] =>
    problems.map((problem) => {
      let screenshotRef: string | null = null;
      const bytes = decodeScreenshotRef(problem.screenshot, resolve);
      if (bytes) {
        const id = randomUUID();
        screenshotRef = `${SCAN_REPORT_SCREENSHOT_PREFIX}${id}`;
        input.screenshots.push({
          id,
          reportId: input.reportId,
          fingerprint: problem.fingerprint,
          bytes,
        });
      }
      const regressionStatus = regressionStatuses[problem.fingerprint];
      const plainDescription = plainScanDescription({
        kind: problem.kind,
        description: problem.description,
        selector: problem.element,
        accessibleName: problem.elementAccessibleName,
        role: problem.elementRole,
      });
      const viewportSize = viewportSizeForHighlight(problem.viewport);
      const highlightRegion =
        problem.highlightBox &&
        problem.element &&
        (looksLikeCssSelector(problem.element) || problem.kind === "link" || problem.kind === "layout" || problem.kind === "contrast")
          ? {
              x: problem.highlightBox.x,
              y: problem.highlightBox.y,
              width: problem.highlightBox.width,
              height: problem.highlightBox.height,
              viewportWidth: viewportSize.width,
              viewportHeight: viewportSize.height,
            }
          : null;
      const linkedFindingId = findingIdByFingerprint.get(problem.fingerprint) ?? null;
      return {
        fingerprint: problem.fingerprint,
        findingId: scanProblemSignoffId({
          findingId: linkedFindingId,
          fingerprint: problem.fingerprint,
        }),
        kind: problem.kind,
        description: sanitizeUntrusted(plainDescription, 2000),
        clientLabel: clientLabelForSeverity(problem.severity),
        viewport: problem.viewport ? sanitizeUntrusted(problem.viewport, 120) : null,
        screenshotRef,
        highlightRegion,
        ...(regressionStatus ? { regressionStatus } : {}),
      };
    });

  const pages: ScanReportPageSnapshot[] = input.scan.pages.map((page) => {
    const routePattern = normalizeRoute(page.url);
    const problems = mapProblems(page.problems);
    return {
      url: sanitizeUntrusted(page.url, 500),
      title: sanitizeUntrusted(page.title, 240),
      routePattern,
      passed: problems.length === 0,
      rechecked: recheckedRoutes.has(routePattern),
      problems,
    };
  });

  const siteLaunch = input.scan.launchBasics?.siteProblems ?? [];
  if (siteLaunch.length > 0) {
    pages.unshift({
      url: sanitizeUntrusted(input.scan.origin, 500),
      title: "Launch basics (site-wide)",
      routePattern: "/",
      passed: false,
      rechecked: false,
      problems: mapProblems(siteLaunch),
    });
  }

  return {
    scanId: input.scan.id,
    siteUrl: sanitizeUntrusted(input.scan.url, 500),
    origin: input.scan.origin,
    scannedAt: input.scan.createdAt,
    scopeLine: sanitizeUntrusted(input.scan.scopeLine, 240),
    pagesChecked: input.scan.pagesChecked,
    pagesPlanned: input.scan.pagesPlanned ?? input.scan.pagesChecked,
    coverageNote: input.scan.note ? sanitizeUntrusted(input.scan.note, 2000) : null,
    summaryLine: sanitizeUntrusted(summaryLine, 500),
    trust: publicScanReportTrust({
      scannedAt: input.scan.createdAt,
      startUrl: input.scan.url,
      origin: input.scan.origin,
    }),
    pages,
    checksPerformed: [...CHECKS_PERFORMED],
    notTested: {
      overLimitPageCount: input.scan.overLimitPageCount,
      robotsSkippedUrls: input.scan.robotsSkippedUrls.map((url) => sanitizeUntrusted(url, 500)),
      standingLimits: [
        ...STANDING_NOT_TESTED,
        ...(input.scan.secretScanSkipped ?? []).map(
          (item) => `Secret scan skipped ${sanitizeUntrusted(item.url, 200)}: ${sanitizeUntrusted(item.reason, 120)}`,
        ),
        ...(input.scan.launchBasics?.notChecked ?? []).map((line) => sanitizeUntrusted(line, 240)),
      ],
    },
    changes,
  };
}

function renderScanReportText(branding: string, body: ScanReportBody, footer: string | null): string {
  const when = body.trust?.scannedAtLabel ?? body.scannedAt.slice(0, 10);
  const lines = [
    branding,
    "Public site scan report",
    `Site: ${body.siteUrl}`,
    ...(body.trust?.runStartedFromUrl ? [`Run started from: ${body.trust.runStartedFromUrl}`] : []),
    `Started: ${when}`,
    "",
    body.summaryLine,
    ...(body.scopeLine ? ["", `Coverage: ${body.scopeLine}`] : [""]),
    ...(body.trust
      ? [
          body.trust.runScopeTitle,
          ...body.trust.runScopeLines.map((line) => `- ${line}`),
          "",
          body.trust.analyticsUserAgentNote,
          "",
        ]
      : []),
    "Changes since last scan",
    body.changes.kind === "first"
      ? "First scan for this site; nothing to compare yet."
      : `New: ${body.changes.newCount}. Fixed: ${body.changes.fixedCount}. Still open: ${body.changes.stillOpenCount}.${
          (body.changes.cameBackCount ?? 0) > 0 ? ` Regressed: ${body.changes.cameBackCount}.` : ""
        }`,
    "",
    "Pages",
    ...body.pages.map((page) => {
      const status = page.passed ? "pass" : "fail";
      const problemLines = page.problems.map((p) => `  - [${p.clientLabel}] ${p.description}`);
      return [`- ${page.title} (${status})`, ...problemLines].join("\n");
    }),
    "",
    "Not tested",
    ...(body.notTested.overLimitPageCount > 0
      ? [`- ${body.notTested.overLimitPageCount} additional page${body.notTested.overLimitPageCount === 1 ? "" : "s"} were not checked (10-page limit).`]
      : []),
    ...body.notTested.robotsSkippedUrls.map((url) => `- Skipped (robots.txt): ${url}`),
    ...body.notTested.standingLimits.map((line) => `- ${line}`),
    footer ? `\n${footer}` : "",
  ];
  return sanitizeUntrusted(lines.join("\n"), 20_000);
}

function fail(status: number, code: string, message: string): DomainFailure {
  return { ok: false, status, code, message };
}

export function generateScanReportFromRun(
  state: QaState,
  ids: IdSource,
  input: {
    organizationId: string;
    scanId: string;
    now: string;
    resolveLqshot?: (id: string) => string | null;
    screenshots?: ScanReportScreenshotBytes[];
    /** When set, used for regression memory (includes compact history). Otherwise live workspace scans only. */
    completedScansNewestFirst?: PublicScanRunRecord[];
  },
): { state: QaState; report: ReportSnapshot; screenshots: ScanReportScreenshotBytes[] } | DomainFailure {
  const scan = state.publicScanRuns.find(
    (run) => run.id === input.scanId && run.organizationId === input.organizationId && run.status === "completed",
  );
  if (!scan) return fail(404, "not_found", "Scan not found or not finished.");

  const merged =
    input.completedScansNewestFirst ??
    completedPublicScansForSite(state.publicScanRuns, input.organizationId, scan.origin);
  const { changes, statusesByFingerprint } = scanReportChangesForRun(merged, scan);

  const reportId = ids.next("report");
  const shots: ScanReportScreenshotBytes[] = input.screenshots ?? [];
  const body = buildScanReportBody({
    scan,
    changes,
    regressionStatuses: statusesByFingerprint,
    reportId,
    screenshots: shots,
    resolveLqshot: input.resolveLqshot,
    findingIdByFingerprint: findingIdByFingerprintForScan(state, scan.id),
  });

  const branding = reportBrandingNameForNewReport(state);
  const footer = reportBrandingFooter(state);
  const problemCount = body.pages.reduce((sum, page) => sum + page.problems.length, 0);
  const version =
    state.reportSnapshots
      .filter((item) => item.applicationId === PUBLIC_SCAN_REPORT_APPLICATION_ID)
      .reduce((max, item) => Math.max(max, item.version), 0) + 1;

  const outcomes: ReportSnapshot["outcomes"] = [
    {
      requirementId: "public-scan",
      title: "Public site scan",
      status: problemCount > 0 ? "failed" : "verified",
      detail:
        problemCount > 0
          ? `${problemCount} problem${problemCount === 1 ? "" : "s"} found in what was checked.`
          : "No problems found in what was checked.",
    },
  ];

  const limitations = [
    "This report reflects an automated public scan, not a manual audit.",
    "Untested areas are listed and are not treated as passed.",
    "Client approval is separate from this report and cannot override a failing result.",
  ];

  const scanFindings = state.findings.filter(
    (finding) =>
      isPublicSiteScanFinding(finding) && finding.publicScanSource?.scanId === scan.id && finding.recordingRef,
  );
  const openFindingClips = scanFindings.map((finding) => ({
    findingId: finding.id,
    title: finding.title,
  }));
  const reportRecordingUploads = openFindingClips.flatMap((clip) => {
    const finding = scanFindings.find((item) => item.id === clip.findingId);
    const ref = finding?.recordingRef;
    if (!ref?.startsWith(FINDING_RECORDING_PREFIX)) return [];
    const bytes = (state.findingRecordingUploads ?? []).find(
      (row) => row.id === ref.slice(FINDING_RECORDING_PREFIX.length),
    );
    if (!bytes) return [];
    return [
      {
        id: randomUUID(),
        reportId,
        findingId: clip.findingId,
        bytes: bytes.bytes,
      },
    ];
  });

  const report: ReportSnapshot = {
    id: reportId,
    applicationId: PUBLIC_SCAN_REPORT_APPLICATION_ID,
    version,
    createdAt: input.now,
    environmentLabel: "Public web",
    build: "public-site-scan",
    brandingName: branding,
    brandingLogoRef: state.reportTemplates[0]?.logoRef ?? null,
    outcomes,
    openIssues: body.pages.flatMap((page) => page.problems.map((p) => p.description)),
    unknowns: [],
    limitations,
    rendered: renderScanReportText(branding, body, footer),
    reportKind: "scan",
    scanSourceId: scan.id,
    scan: body,
    openFindingClips: openFindingClips.length > 0 ? openFindingClips : undefined,
  };

  const next = appendActivity(
    {
      ...state,
      reportSnapshots: [...state.reportSnapshots, report],
      reportScreenshotUploads: [...(state.reportScreenshotUploads ?? []), ...shots],
      clientReportRecordingUploads: [
        ...(state.clientReportRecordingUploads ?? []),
        ...reportRecordingUploads,
      ],
    },
    ids,
    {
      applicationId: PUBLIC_SCAN_REPORT_APPLICATION_ID,
      applicationName: scan.domain,
      type: "report",
      summary: `Generated public scan report for ${scan.domain}.`,
      detail: body.summaryLine,
      occurredAt: input.now,
      fixture: false,
    },
  );

  return { state: next, report, screenshots: shots };
}