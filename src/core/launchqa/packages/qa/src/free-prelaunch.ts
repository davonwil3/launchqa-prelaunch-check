import type { SetupFinding } from "./contact-form/setup-checks";
import { findingCategoryForScanProblem } from "./scan-finding-category";
import { collapseCrossPageScanFindings } from "./scan-cross-page-dedupe";
import type { PresentedScanProblem } from "./scan-finding-present";
import { presentScanProblem } from "./scan-finding-present";
import {
  partitionPresentedScanPages,
  partitionPresentedSiteProblems,
  summarizePresentedScanProblems,
  type PresentedScanPageSlice,
  type RankedScanProblem,
} from "./scan-client-summary";
import type { ScanPageResult } from "./site-scan";
import { freePrelaunchReportTrust, type ReportTrustSnapshot } from "./report-trust";
import { partialCoverageSummary } from "./scan-partial-coverage";
import { FREE_PRELAUNCH_SHIPPED_CHECKS } from "./free-prelaunch-shipped-checks";

export { FREE_PRELAUNCH_SHIPPED_CHECKS };

export const FREE_PRELAUNCH_CATEGORY_LABEL = {
  functional: "Launch and page behavior",
  ux: "Layout and mobile",
  security: "Security",
} as const;

export type FreePrelaunchCategorySection = {
  category: keyof typeof FREE_PRELAUNCH_CATEGORY_LABEL;
  label: string;
  problems: Array<{ problem: PresentedScanProblem; pageUrl: string; pageTitle: string }>;
};

export type FreePrelaunchClientSummary = {
  fixCount: number;
  topRanked: RankedScanProblem[];
};

const ALLOWED_RULE_IDS = new Set([
  "link",
  "console",
  "request",
  "launch.title.missing",
  "launch.hidden.noindex_meta_robots",
  "launch.hidden.noindex_meta_googlebot",
  "launch.hidden.noindex_header",
  "launch.hidden.robots_site",
  "launch.https.no_redirect",
  "launch.meta.description.missing",
  "launch.canonical.missing",
  "launch.canonical.staging",
  "launch.canonical.other_host",
  "launch.preview.missing_both",
  "launch.preview.missing_og_title",
  "launch.preview.missing_og_image",
  "launch.image.missing_alt",
  "launch.mixed_content.http_resource",
  "launch.mobile.missing_viewport_meta",
  "launch.mobile.horizontal_overflow",
  "launch.security.headers_advice",
  "launch.page.slow_full_load",
]);

const EXCLUDED_KINDS = new Set(["layout", "contrast", "secret"]);

export function freePrelaunchProblemAllowed(problem: { kind: string; ruleId: string }): boolean {
  if (EXCLUDED_KINDS.has(problem.kind)) return false;
  if (problem.kind === "link" || problem.kind === "console" || problem.kind === "request") return true;
  if (problem.kind === "launch") return ALLOWED_RULE_IDS.has(problem.ruleId);
  return false;
}

export function filterFreePrelaunchProblems<T extends { kind: string; ruleId: string }>(problems: T[]): T[] {
  return problems.filter(freePrelaunchProblemAllowed);
}

export function fixHintForProblem(
  problem: { kind: string; ruleId: string; description: string },
  pageUrl?: string | null,
): string {
  switch (problem.ruleId) {
    case "launch.title.missing":
      return "Add a clear, unique <title> in the page head.";
    case "launch.meta.description.missing":
      return 'Add <meta name="description" content="..."> with a short summary of the page.';
    case "launch.canonical.missing":
      return pageUrl
        ? `Add <link rel="canonical" href="${pageUrl}"> in the head, or the live production URL for this page.`
        : "Add a canonical link in the head pointing at this page's live production URL.";
    case "launch.canonical.staging":
      return pageUrl
        ? `Point the canonical for ${pageUrl} at the live production URL, then redeploy.`
        : "Point the canonical at the live production URL, then redeploy.";
    case "launch.canonical.other_host":
      return pageUrl
        ? `Point the canonical for ${pageUrl} at this page's own URL on your live domain, or confirm you meant to syndicate elsewhere.`
        : "Point the canonical at this page's own URL on your live domain, or confirm you meant to syndicate to the other host.";
    case "launch.preview.missing_both":
    case "launch.preview.missing_og_title":
    case "launch.preview.missing_og_image":
      return "Add og:title and og:image meta tags in the head so link previews show a headline and image.";
    case "launch.image.missing_alt":
      return "Add alt text to meaningful images, or use alt=\"\" for decorative ones.";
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
      return "Remove noindex from the meta name=\"robots\" tag on the live page, or narrow it to pages that should stay hidden.";
    case "launch.hidden.noindex_meta_googlebot":
      return "Remove noindex from the meta name=\"googlebot\" tag before launch.";
    case "launch.hidden.noindex_header":
      return "Remove noindex from the X-Robots-Tag response header on this URL.";
    case "launch.hidden.robots_site":
      return "Allow crawlers in robots.txt (or remove Disallow: /) when the site should be public.";
    case "launch.https.no_redirect":
      return "Redirect http:// to https:// at your host or CDN so visitors always land on HTTPS.";
    case "link":
      return "Fix or remove the link, or update it to a URL that returns a success response.";
    case "console":
      return "Open the page in Chrome DevTools, fix the script or asset error, and redeploy.";
    case "request":
      return "Fix the failing URL (404, 500, or blocked resource) or remove the reference from the page.";
    default:
      return "Fix the underlying cause on the page, redeploy, and run the check again.";
  }
}

export type FreePrelaunchCheckOutcome = "passed" | "issue_found" | "advisory" | "not_checked";

export type FreePrelaunchCheckStatus = {
  id: string;
  name: string;
  outcome: FreePrelaunchCheckOutcome;
  detailAnchorId: string | null;
};

export type FreePrelaunchIssueGroup = {
  id: string;
  title: string;
  clientLabel: "needs fixing" | "worth a look";
  fixHint: string;
  whyLine?: string;
  pages: Array<{ url: string; title: string }>;
  findings: Array<{ description: string; pageUrl: string | null }>;
};

export type FreePrelaunchReportFinding = {
  description: string;
  clientLabel: "needs fixing" | "worth a look";
  fixHint: string;
  viewport: string | null;
};

export type FreePrelaunchReportPage = {
  url: string;
  title: string;
  findings: FreePrelaunchReportFinding[];
};

export type FreePrelaunchContactFormSection = {
  pageUrl: string;
  pageTitle: string;
  findings: SetupFinding[];
};

export type FreePrelaunchScanContext = {
  pagesScanned: number;
  linkCheckAttempted: boolean;
  mobileCapture: boolean;
  browserCapture: boolean;
  siteChecksAttempted: boolean;
  contactFormCheckAttempted?: boolean;
};

export type FreePrelaunchReportBody = {
  siteUrl: string;
  origin: string;
  scannedAt: string;
  expiresAt?: string;
  scopeLine: string;
  summaryLine: string;
  pages: FreePrelaunchReportPage[];
  siteFindings: FreePrelaunchReportFinding[];
  checksPerformed: readonly string[];
  checkStatuses?: FreePrelaunchCheckStatus[];
  issueGroups?: FreePrelaunchIssueGroup[];
  contactFormSections?: FreePrelaunchContactFormSection[];
  pagesFoundNotReached?: string[];
  pagesNotChecked?: string[];
  pagesPlanned?: number;
  partialCoverageSummary?: string | null;
  partialTimeout?: boolean;
  branding?: { agencyName: string | null };
  trust?: ReportTrustSnapshot;
  clientSummary?: FreePrelaunchClientSummary;
  presentedPages?: PresentedScanPageSlice[];
  presentedSite?: ReturnType<typeof partitionPresentedSiteProblems>;
  categorySections?: FreePrelaunchCategorySection[];
  possibleIssues?: Array<{
    problem: PresentedScanProblem;
    reason: string;
    pageUrl: string;
    pageTitle: string;
  }>;
};

type CheckSpec = {
  id: string;
  name: (typeof FREE_PRELAUNCH_SHIPPED_CHECKS)[number];
  ruleIds: readonly string[];
  kinds: readonly string[];
  scope: "site" | "page";
  needsPages?: boolean;
  needsLinkCheck?: boolean;
  needsMobileCapture?: boolean;
  needsBrowserCapture?: boolean;
  needsSiteChecks?: boolean;
  needsContactFormCheck?: boolean;
};

const CHECK_SPECS: CheckSpec[] = [
  {
    id: "broken_links",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[0],
    ruleIds: [],
    kinds: ["link"],
    scope: "page",
    needsPages: true,
    needsLinkCheck: true,
    needsBrowserCapture: true,
  },
  {
    id: "title",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[1],
    ruleIds: ["launch.title.missing"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "noindex",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[2],
    ruleIds: [
      "launch.hidden.noindex_meta_robots",
      "launch.hidden.noindex_meta_googlebot",
      "launch.hidden.noindex_header",
    ],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "console",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[3],
    ruleIds: [],
    kinds: ["console"],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "request",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[4],
    ruleIds: [],
    kinds: ["request"],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "robots_site",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[5],
    ruleIds: ["launch.hidden.robots_site"],
    kinds: [],
    scope: "site",
    needsSiteChecks: true,
  },
  {
    id: "https_redirect",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[6],
    ruleIds: ["launch.https.no_redirect"],
    kinds: [],
    scope: "site",
    needsSiteChecks: true,
  },
  {
    id: "meta_description",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[7],
    ruleIds: ["launch.meta.description.missing"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "canonical",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[8],
    ruleIds: ["launch.canonical.missing", "launch.canonical.staging", "launch.canonical.other_host"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "open_graph",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[9],
    ruleIds: ["launch.preview.missing_both", "launch.preview.missing_og_title", "launch.preview.missing_og_image"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "image_alt",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[10],
    ruleIds: ["launch.image.missing_alt"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "mixed_content",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[11],
    ruleIds: ["launch.mixed_content.http_resource"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "mobile",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[12],
    ruleIds: ["launch.mobile.missing_viewport_meta", "launch.mobile.horizontal_overflow"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsMobileCapture: true,
    needsBrowserCapture: true,
  },
  {
    id: "security_headers",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[13],
    ruleIds: ["launch.security.headers_advice"],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
  },
  {
    id: "contact_form_setup",
    name: FREE_PRELAUNCH_SHIPPED_CHECKS[14],
    ruleIds: [],
    kinds: [],
    scope: "page",
    needsPages: true,
    needsBrowserCapture: true,
    needsContactFormCheck: true,
  },
];

type ProblemRow = {
  problem: ScanPageResult["problems"][number];
  pageUrl: string | null;
  pageTitle: string | null;
};

function clientLabel(severity: string): "needs fixing" | "worth a look" {
  return severity === "critical" || severity === "high" ? "needs fixing" : "worth a look";
}

function problemMatchesSpec(
  problem: { kind: string; ruleId: string },
  spec: CheckSpec,
): boolean {
  if (spec.kinds.includes(problem.kind)) return true;
  return spec.ruleIds.includes(problem.ruleId);
}

function canRunCheck(spec: CheckSpec, context: FreePrelaunchScanContext): boolean {
  if (spec.needsSiteChecks && !context.siteChecksAttempted) return false;
  if (spec.scope === "site") return context.siteChecksAttempted;
  if (spec.needsPages && context.pagesScanned === 0) return false;
  if (spec.needsBrowserCapture && !context.browserCapture) return false;
  if (spec.needsLinkCheck && !context.linkCheckAttempted) return false;
  if (spec.needsMobileCapture && !context.mobileCapture) return false;
  if (spec.needsContactFormCheck && !context.contactFormCheckAttempted) return false;
  return true;
}

function outcomeForMatches(
  matches: ScanPageResult["problems"],
): FreePrelaunchCheckOutcome {
  if (matches.length === 0) return "passed";
  if (matches.every((problem) => clientLabel(problem.severity) === "worth a look")) return "advisory";
  return "issue_found";
}

function groupKey(problem: { kind: string; ruleId: string; fingerprint?: string }): string {
  if (problem.fingerprint) return problem.fingerprint;
  if (problem.ruleId === "launch.security.headers_advice") {
    return "launch.security.headers_advice";
  }
  if (problem.kind === "link" || problem.kind === "console" || problem.kind === "request") {
    return problem.kind;
  }
  return problem.ruleId;
}

function slimStoredScreenshot(problem: PresentedScanProblem): PresentedScanProblem {
  const shot = problem.screenshot?.trim() ?? "";
  if (shot.startsWith("data:image/") && shot.length > 120_000) {
    return { ...problem, screenshot: null, previewScreenshot: null };
  }
  return problem;
}

function categorySectionsFromPrimary(
  rows: Array<{ problem: PresentedScanProblem; pageUrl: string; pageTitle: string }>,
): FreePrelaunchCategorySection[] {
  const buckets = new Map<keyof typeof FREE_PRELAUNCH_CATEGORY_LABEL, FreePrelaunchCategorySection["problems"]>();
  for (const row of rows) {
    const category = findingCategoryForScanProblem(row.problem);
    const list = buckets.get(category) ?? [];
    list.push({ problem: row.problem, pageUrl: row.pageUrl, pageTitle: row.pageTitle });
    buckets.set(category, list);
  }
  const order: Array<keyof typeof FREE_PRELAUNCH_CATEGORY_LABEL> = ["functional", "ux", "security"];
  return order
    .filter((category) => (buckets.get(category)?.length ?? 0) > 0)
    .map((category) => ({
      category,
      label: FREE_PRELAUNCH_CATEGORY_LABEL[category],
      problems: buckets.get(category) ?? [],
    }));
}

function groupTitleForProblems(problems: ScanPageResult["problems"]): string {
  const first = problems[0];
  if (!first) return "Issue";
  for (const spec of CHECK_SPECS) {
    if (problemMatchesSpec(first, spec)) return spec.name;
  }
  return first.description;
}

function summaryLineForGroups(groups: FreePrelaunchIssueGroup[]): string {
  if (groups.length === 0) {
    return "Nothing stood out on the pages checked. Still run the manual checklist before handoff.";
  }
  const pages = new Set<string>();
  for (const group of groups) {
    for (const page of group.pages) pages.add(page.url);
  }
  const issueTypes = groups.length;
  const pageCount = pages.size;
  if (pageCount === 0) {
    return issueTypes === 1 ? "1 site-wide issue." : `${issueTypes} site-wide issues.`;
  }
  if (issueTypes === 1 && pageCount === 1) return "1 issue on 1 page.";
  if (issueTypes === 1) return `1 issue across ${pageCount} pages.`;
  if (pageCount === 1) return `${issueTypes} issues on 1 page.`;
  return `${issueTypes} issues across ${pageCount} pages.`;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function issueGroupSeverity(members: ProblemRow[]): number {
  return Math.min(...members.map((row) => SEVERITY_RANK[row.problem.severity] ?? 2));
}

function sortIssueGroups(groups: FreePrelaunchIssueGroup[], membersByKey: Map<string, ProblemRow[]>): FreePrelaunchIssueGroup[] {
  const rankFor = (group: FreePrelaunchIssueGroup) => {
    const key = group.id.replace(/^issue-/, "").replace(/-/g, ".");
    const altKey = group.id.includes("security-headers") ? "launch.security.headers_advice" : key;
    const rows =
      membersByKey.get(altKey) ??
      membersByKey.get(group.id.replace(/^issue-/, "")) ??
      [];
    if (rows.length === 0) {
      if (group.title.includes("Security header advice")) return 3;
      return group.clientLabel === "worth a look" ? 3 : 1;
    }
    return issueGroupSeverity(rows);
  };
  return [...groups].sort((a, b) => {
    const rankDiff = rankFor(a) - rankFor(b);
    if (rankDiff !== 0) return rankDiff;
    const secA = a.title.includes("Security header advice") || a.title === FREE_PRELAUNCH_SHIPPED_CHECKS[13];
    const secB = b.title.includes("Security header advice") || b.title === FREE_PRELAUNCH_SHIPPED_CHECKS[13];
    if (secA !== secB) return secA ? 1 : -1;
    return a.title.localeCompare(b.title);
  });
}

function buildIssueGroups(rows: ProblemRow[]): FreePrelaunchIssueGroup[] {
  const grouped = new Map<string, ProblemRow[]>();
  for (const row of rows) {
    const key = groupKey(row.problem);
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  return [...grouped.entries()].map(([key, members]) => {
    const problems = members.map((row) => row.problem);
    const label =
      problems.some((problem) => clientLabel(problem.severity) === "needs fixing")
        ? "needs fixing"
        : "worth a look";
    const pageMap = new Map<string, { url: string; title: string }>();
    for (const row of members) {
      if (!row.pageUrl) continue;
      pageMap.set(row.pageUrl, { url: row.pageUrl, title: row.pageTitle || row.pageUrl });
    }
    for (const problem of problems) {
      for (const item of problem.occurrencePages ?? []) {
        pageMap.set(item.url, item);
      }
    }
    const pages = [...pageMap.values()].sort((a, b) => a.url.localeCompare(b.url));
    const sampleUrl = pages[0]?.url ?? null;
    const sampleProblem = problems[0];
    const securityAdviceGroup = key === "launch.security.headers_advice";
    const uniqueMissing = new Set<string>();
    if (securityAdviceGroup) {
      for (const problem of problems) {
        const match = problem.description.match(/missing (.+)\. This is setup guidance/i);
        if (match?.[1]) uniqueMissing.add(match[1]);
      }
    }
    const combinedTitle = securityAdviceGroup
      ? FREE_PRELAUNCH_SHIPPED_CHECKS[13]
      : groupTitleForProblems(problems);
    const whyLine = sampleProblem.plainExplanation ?? undefined;
    const combinedFindings = securityAdviceGroup
      ? [
          {
            description:
              uniqueMissing.size > 0
                ? `Security header advice: HTML responses are often missing ${[...uniqueMissing].join("; ")}. This is optional hardening, not a confirmed vulnerability.`
                : problems[0]?.plainMeasured ?? problems[0]?.description ?? combinedTitle,
            pageUrl: null,
          },
        ]
      : members.map((row) => ({
          description: row.problem.plainMeasured ?? row.problem.description,
          pageUrl: row.pageUrl,
        }));
  const occurrence = problems.find((p) => p.occurrenceSummary)?.occurrenceSummary;
  return {
      id: issueAnchorId(problems[0]),
      title: problems[0]?.plainTitle ?? combinedTitle,
      clientLabel: label,
      fixHint: sampleProblem.plainFix ?? fixHintForProblem(sampleProblem, sampleUrl),
      whyLine: occurrence ? `${whyLine ?? ""} ${occurrence}`.trim() : whyLine,
      pages,
      findings: combinedFindings,
    };
  });
}

function issueAnchorId(problem: { kind: string; ruleId: string }): string {
  return `issue-${groupKey(problem).replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
}

function contactFormOutcome(sections: FreePrelaunchContactFormSection[]): FreePrelaunchCheckOutcome {
  const actionable = sections.flatMap((section) =>
    section.findings.filter((finding) => finding.severity === "problem" || finding.severity === "warning"),
  );
  if (actionable.length === 0) {
    const anyForm = sections.some((section) => section.findings.length > 0);
    return anyForm ? "passed" : "passed";
  }
  if (actionable.every((finding) => finding.severity === "warning")) return "advisory";
  return "issue_found";
}

function buildCheckStatuses(
  rows: ProblemRow[],
  context: FreePrelaunchScanContext,
  contactFormSections: FreePrelaunchContactFormSection[],
): FreePrelaunchCheckStatus[] {
  return CHECK_SPECS.map((spec) => {
    if (spec.id === "contact_form_setup") {
      const runnable = canRunCheck(spec, context);
      const outcome = !runnable ? "not_checked" : contactFormOutcome(contactFormSections);
      const formGroups = contactFormIssueGroups(contactFormSections);
      const hasDetails = outcome === "issue_found" || outcome === "advisory";
      return {
        id: spec.id,
        name: spec.name,
        outcome,
        detailAnchorId: hasDetails && formGroups[0] ? formGroups[0].id : null,
      };
    }
    const matching = rows.map((row) => row.problem).filter((problem) => problemMatchesSpec(problem, spec));
    const outcome = !canRunCheck(spec, context) ? "not_checked" : outcomeForMatches(matching);
    const anchor = matching[0] ? issueAnchorId(matching[0]) : null;
    return {
      id: spec.id,
      name: spec.name,
      outcome,
      detailAnchorId:
        outcome === "issue_found" || outcome === "advisory" ? anchor : null,
    };
  });
}

function contactFormIssueGroups(sections: FreePrelaunchContactFormSection[]): FreePrelaunchIssueGroup[] {
  const groups: FreePrelaunchIssueGroup[] = [];
  for (const section of sections) {
    for (const finding of section.findings) {
      if (finding.severity === "passed" || finding.severity === "info") continue;
      const clientLabel = finding.severity === "problem" ? "needs fixing" : "worth a look";
      groups.push({
        id: `issue-contact-form-${finding.id}-${section.pageUrl.replace(/[^a-z0-9]+/gi, "-")}`.toLowerCase(),
        title: finding.title,
        clientLabel,
        fixHint: finding.fix,
        pages: [{ url: section.pageUrl, title: section.pageTitle }],
        findings: [{ description: finding.explanation, pageUrl: section.pageUrl }],
      });
    }
  }
  return groups;
}

const DEFAULT_SCAN_CONTEXT: FreePrelaunchScanContext = {
  pagesScanned: 0,
  linkCheckAttempted: false,
  mobileCapture: false,
  browserCapture: false,
  siteChecksAttempted: false,
};

export function defaultScanContextFromPages(pagesScanned: number): FreePrelaunchScanContext {
  return {
    pagesScanned,
    linkCheckAttempted: pagesScanned > 0,
    mobileCapture: pagesScanned > 0,
    browserCapture: pagesScanned > 0,
    siteChecksAttempted: true,
    contactFormCheckAttempted: pagesScanned > 0,
  };
}

export function buildFreePrelaunchReport(input: {
  siteUrl: string;
  origin: string;
  scannedAt: string;
  expiresAt?: string;
  scopeLine: string;
  pages: ScanPageResult[];
  siteProblems: ScanPageResult["problems"];
  scanContext?: FreePrelaunchScanContext;
  pagesFoundNotReached?: string[];
  pagesNotChecked?: string[];
  pagesPlanned?: number;
  partialTimeout?: boolean;
  contactFormPages?: Array<{ pageUrl: string; pageTitle: string; findings: SetupFinding[] }>;
  branding?: { agencyName: string | null };
}): FreePrelaunchReportBody {
  const collapsedPages = collapseCrossPageScanFindings(input.pages).map((page) => ({
    ...page,
    problems: page.problems.map((problem) =>
      slimStoredScreenshot(presentScanProblem(problem, page.title, page.url)),
    ),
  }));
  const sitePresented = input.siteProblems.map((problem) =>
    slimStoredScreenshot(presentScanProblem(problem, "Site-wide", input.origin)),
  );

  const context = input.scanContext ?? {
    ...DEFAULT_SCAN_CONTEXT,
    pagesScanned: input.pages.length,
    linkCheckAttempted: input.pages.length > 0,
    mobileCapture: input.pages.length > 0,
    browserCapture: input.pages.length > 0,
    siteChecksAttempted: true,
  };

  const problemRows: ProblemRow[] = [];
  for (const problem of filterFreePrelaunchProblems(sitePresented)) {
    problemRows.push({ problem, pageUrl: null, pageTitle: null });
  }
  for (const page of collapsedPages) {
    for (const problem of filterFreePrelaunchProblems(page.problems)) {
      problemRows.push({ problem, pageUrl: page.url, pageTitle: page.title });
    }
  }

  const presentedPages = partitionPresentedScanPages(collapsedPages).map((page) => ({
    ...page,
    primary: page.primary.map(slimStoredScreenshot),
    possible: page.possible.map((row) => ({
      ...row,
      problem: slimStoredScreenshot(row.problem),
    })),
  }));
  const sitePartition = partitionPresentedSiteProblems(sitePresented);
  const presentedSite = {
    primary: sitePartition.primary.map(slimStoredScreenshot),
    possible: sitePartition.possible.map((row) => ({
      ...row,
      problem: slimStoredScreenshot(row.problem),
    })),
  };
  const clientSummary = summarizePresentedScanProblems({
    pages: collapsedPages,
    siteProblems: sitePresented,
    siteOrigin: input.origin,
  });
  const primaryRows: Array<{ problem: PresentedScanProblem; pageUrl: string; pageTitle: string }> = [];
  for (const page of presentedPages) {
    for (const problem of page.primary) {
      primaryRows.push({ problem, pageUrl: page.url, pageTitle: page.title });
    }
  }
  for (const problem of presentedSite.primary) {
    primaryRows.push({ problem, pageUrl: input.origin, pageTitle: "Site-wide" });
  }
  const categorySections = categorySectionsFromPrimary(primaryRows);
  const possibleIssues = [
    ...presentedSite.possible.map(({ problem, reason }) => ({
      problem,
      reason,
      pageUrl: input.origin,
      pageTitle: "Site-wide",
    })),
    ...presentedPages.flatMap((page) =>
      page.possible.map(({ problem, reason }) => ({
        problem,
        reason,
        pageUrl: page.url,
        pageTitle: page.title,
      })),
    ),
  ];

  const contactFormSections: FreePrelaunchContactFormSection[] = (input.contactFormPages ?? []).map((page) => ({
    pageUrl: page.pageUrl,
    pageTitle: page.pageTitle,
    findings: page.findings,
  }));
  const memberGrouped = new Map<string, ProblemRow[]>();
  for (const row of problemRows) {
    const key = groupKey(row.problem);
    const list = memberGrouped.get(key) ?? [];
    list.push(row);
    memberGrouped.set(key, list);
  }
  const issueGroups = sortIssueGroups(
    [...buildIssueGroups(problemRows), ...contactFormIssueGroups(contactFormSections)],
    memberGrouped,
  );
  const checkStatuses = buildCheckStatuses(problemRows, context, contactFormSections);

  const siteFindings = filterFreePrelaunchProblems(sitePresented).map((problem) => ({
    description: problem.plainMeasured ?? problem.description,
    clientLabel: clientLabel(problem.severity),
    fixHint: problem.plainFix ?? fixHintForProblem(problem, null),
    viewport: problem.viewport,
  }));

  const pages: FreePrelaunchReportPage[] = collapsedPages.map((page) => ({
    url: page.url,
    title: page.title,
    findings: filterFreePrelaunchProblems(page.problems).map((problem) => ({
      description: problem.plainMeasured ?? problem.description,
      clientLabel: clientLabel(problem.severity),
      fixHint: problem.plainFix ?? fixHintForProblem(problem, page.url),
      viewport: problem.viewport,
    })),
  }));

  const summaryLine = summaryLineForGroups(issueGroups);

  const outcomeRank: Record<FreePrelaunchCheckOutcome, number> = {
    issue_found: 0,
    advisory: 1,
    passed: 2,
    not_checked: 3,
  };
  const sortedChecks = [...checkStatuses].sort(
    (a, b) => outcomeRank[a.outcome] - outcomeRank[b.outcome] || a.name.localeCompare(b.name),
  );

  return {
    siteUrl: input.siteUrl,
    origin: input.origin,
    scannedAt: input.scannedAt,
    scopeLine: input.scopeLine,
    summaryLine,
    pages,
    siteFindings,
    checksPerformed: FREE_PRELAUNCH_SHIPPED_CHECKS,
    checkStatuses: sortedChecks,
    issueGroups,
    expiresAt: input.expiresAt,
    contactFormSections: contactFormSections.length > 0 ? contactFormSections : undefined,
    pagesFoundNotReached:
      input.pagesFoundNotReached && input.pagesFoundNotReached.length > 0
        ? input.pagesFoundNotReached
        : undefined,
    pagesNotChecked:
      input.pagesNotChecked && input.pagesNotChecked.length > 0 ? input.pagesNotChecked : undefined,
    pagesPlanned: input.pagesPlanned,
    partialCoverageSummary: partialCoverageSummary(
      input.pages.length,
      input.pagesPlanned ?? input.pages.length,
    ),
    partialTimeout: input.partialTimeout || undefined,
    branding: input.branding,
    clientSummary,
    presentedPages,
    presentedSite,
    categorySections,
    possibleIssues: possibleIssues.length > 0 ? possibleIssues : undefined,
    trust: freePrelaunchReportTrust({
      scannedAt: input.scannedAt,
      startUrl: input.siteUrl,
      origin: input.origin,
    }),
  };
}