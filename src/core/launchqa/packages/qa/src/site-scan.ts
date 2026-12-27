import { urlPathTemplate } from "./discovery-url-template";
import { createPageSampler, legalPageKind, PAGE_PRIORITY, pagePriority } from "./scan-page-rules";
import type { CaptureSecretFinding, PublicPageCapture } from "../../contracts/src/scan";
import { attachScanFindingScreenshots } from "./finding-screenshot-attach";
import { isNonVisualScanFinding } from "./finding-screenshot-policy";
import { finalizePublicScanProblems } from "./scan-finding-present";
import { interactionProblemsFromChecks } from "./public-scan-interaction-check";
import { DEFAULT_DENY_PATH_FRAGMENTS } from "./app-map-engine";
import { isDeniedScanPageUrl } from "./deny-path";
import { normalizeDiscoveryUrl, redactSignal } from "./discovery";
import type { Severity, VisualCapture } from "./state";
import { findingFingerprint, normalizeRoute, siteWideScanFingerprint } from "./fingerprint";
import { scanVisualIssues } from "./visual";
import {
  launchCaptureExtrasProblems,
  launchDuplicateTitleProblems,
  launchProblemsForPage,
  type LaunchProblem,
} from "./launch-basics";
import { humanRuleProblemsForPage } from "./scan-human-rules";
import { applyConfidenceToProblems } from "./scan-problem-confidence";
import {
  isIgnorablePublicScanConsoleError,
  isIgnorablePublicScanFailedRequest,
} from "./public-scan-tracking";
import { PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE } from "./public-scan-page-load";
import { axeScanProblems } from "./check-engines/axe-problems";
import { webVitalIssues } from "./check-engines/web-vitals";
import { isSuppressedFinding } from "./check-engines/suppressions";
import {
  corsProblems,
  formSecurityProblems,
  platformConfigProblems,
  securityHeaderProblemsFromCapture,
} from "./check-engines/public-scan-security";
import { rankLoggedInScanCandidates } from "./scan-page-priority";
import { LOGGED_IN_DISCOVERY_CANDIDATE_LIMIT } from "./scan-limits";
import { extractLoggedInShellPinUrls, PUBLIC_STRUCTURE_TAG_PATTERN, TOP_NAV_TAG_PATTERN } from "./logged-in-shell-discovery";
import { samePublicScanSite } from "../../policy/src/scan-site-origin";

export const SCAN_PAGE_LIMIT = 10;
export const SCAN_LINK_LIMIT = 40;
export const MIN_REQUEST_DELAY_MS = 750;
export const SCAN_CONNECT_HREF = "/applications?connect=1";

const SPECIFIC_AGENTS = ["launchqa-scan", "launchqa"];

export type RobotsRule = { type: "allow" | "disallow"; path: string };

export type RobotsPolicy = {
  rules: RobotsRule[];
  crawlDelaySeconds: number | null;
  sitemaps: string[];
};

type RobotsGroup = {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySeconds: number | null;
};

export function parseRobots(text: string): RobotsPolicy {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  const sitemaps: string[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const split = line.indexOf(":");
    if (split < 0) continue;
    const field = line.slice(0, split).trim().toLowerCase();
    const value = line.slice(split + 1).trim();
    if (field === "user-agent") {
      const agent = value.toLowerCase();
      if (!current || current.rules.length > 0 || current.crawlDelaySeconds != null) {
        current = { agents: [], rules: [], crawlDelaySeconds: null };
        groups.push(current);
      }
      current.agents.push(agent);
      continue;
    }
    if (field === "sitemap" && value) {
      sitemaps.push(value);
      continue;
    }
    if (!current) {
      current = { agents: ["*"], rules: [], crawlDelaySeconds: null };
      groups.push(current);
    }
    if (field === "allow" || field === "disallow") {
      current.rules.push({ type: field, path: value });
      continue;
    }
    if (field === "crawl-delay") {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0 && delay <= 60) current.crawlDelaySeconds = delay;
    }
  }

  const chosen = chooseGroups(groups);
  const delays = chosen
    .map((group) => group.crawlDelaySeconds)
    .filter((delay): delay is number => delay != null);
  return {
    rules: chosen.flatMap((group) => group.rules),
    crawlDelaySeconds: delays.length > 0 ? Math.max(...delays) : null,
    sitemaps,
  };
}

function chooseGroups(groups: RobotsGroup[]): RobotsGroup[] {
  for (const agent of SPECIFIC_AGENTS) {
    const match = groups.filter((group) => group.agents.includes(agent));
    if (match.length > 0) return match;
  }
  return groups.filter((group) => group.agents.includes("*"));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pathMatches(pathname: string, pattern: string): boolean {
  const end = pattern.endsWith("$");
  const source = end ? pattern.slice(0, -1) : pattern;
  const body = source.split("*").map((part) => escapeRegex(part)).join(".*");
  return new RegExp(`^${body}${end ? "$" : ""}`).test(pathname);
}

/** Empty Disallow means allow. Longest match wins. Allow wins a tie. */
/** Search crawlers only — verified logged-in owner scans may bypass disallow rules. */
export function createScanRobotsAllows(input: {
  robotsText: string;
  ignoreDisallowRules?: boolean;
}): (pathname: string) => boolean {
  if (input.ignoreDisallowRules) return () => true;
  const policy = parseRobots(input.robotsText);
  return (pathname) => robotsAllows(pathname, policy);
}

export function pathnameOnLoginPath(pathname: string, loginPath: string): boolean {
  const login = loginPath.toLowerCase().replace(/\/$/, "") || "/";
  const path = pathname.toLowerCase().replace(/\/$/, "") || "/";
  return path === login || path.startsWith(`${login}/`);
}

export function robotsAllows(pathname: string, policy: RobotsPolicy): boolean {
  let best: { type: "allow" | "disallow"; length: number } | null = null;
  for (const rule of policy.rules) {
    if (!rule.path) continue;
    if (!pathMatches(pathname, rule.path)) continue;
    const length = rule.path.length;
    if (!best || length > best.length || (length === best.length && rule.type === "allow")) {
      best = { type: rule.type, length };
    }
  }
  return !best || best.type === "allow";
}

export function extractAnchors(html: string): Array<{ href: string; text: string }> {
  const anchors: Array<{ href: string; text: string }> = [];
  const pattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) && anchors.length < 300) {
    const href = readHref(match[1] ?? "");
    if (!href) continue;
    const text = (match[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
    anchors.push({ href, text });
  }
  return anchors;
}

function readHref(attributes: string): string | null {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
  const href = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  const trimmed = href.trim();
  return trimmed || null;
}

export function sitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  const pattern = /<loc>\s*([^<]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) && locs.length < 200) {
    locs.push((match[1] ?? "").trim().replace(/&amp;/g, "&"));
  }
  return locs;
}

export function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex[\s>]/i.test(xml);
}

export function selectScanPages(input: {
  origin: string;
  startUrl: string;
  candidates: string[];
  allows: (pathname: string) => boolean;
  limit?: number;
  denyPathFragments?: readonly string[];
  excludeLoginPath?: string | null;
  /** Verified logged-in scan: rank app shell routes above marketing and dedupe by path template. */
  prioritizeLoggedInAppRoutes?: boolean;
  /** Always selected first when allowed (e.g. post-login landing). */
  pinUrls?: string[];
}): {
  pages: string[];
  skippedByRobots: string[];
  overLimitPageCount: number;
  overLimitUrls: string[];
  discoveryCandidateUrls?: string[];
} {
  const limit = input.limit ?? SCAN_PAGE_LIMIT;
  if (input.prioritizeLoggedInAppRoutes) {
    return selectLoggedInPrioritizedScanPages(input, limit);
  }
  const pages: string[] = [];
  const skippedByRobots: string[] = [];
  const overLimitUrls: string[] = [];
  const discoveryCandidateUrls: string[] = [];
  let overLimitPageCount = 0;
  const seen = new Set<string>();
  const sample = createPageSampler();
  const startPage = normalizeDiscoveryUrl(input.startUrl, input.startUrl);
  for (const raw of input.candidates) {
    const normalized = normalizeDiscoveryUrl(raw, input.startUrl);
    if (!normalized || seen.has(normalized)) continue;
    let url: URL;
    try {
      url = new URL(normalized);
    } catch {
      continue;
    }
    if (url.origin !== input.origin) continue;
    seen.add(normalized);
    if (isDeniedScanPageUrl(normalized, input.denyPathFragments)) {
      continue;
    }
    if (input.excludeLoginPath && pathnameOnLoginPath(url.pathname, input.excludeLoginPath)) {
      continue;
    }
    // The page the user asked for is always checked, whatever it is.
    const requested = normalized === startPage;
    if (!input.allows(url.pathname)) {
      if (requested || !legalPageKind(normalized)) skippedByRobots.push(normalized);
      continue;
    }
    discoveryCandidateUrls.push(normalized);
    if (!requested && !sample(normalized)) continue;
    if (pages.length >= limit) {
      overLimitPageCount += 1;
      if (overLimitUrls.length < 25) overLimitUrls.push(normalized);
      continue;
    }
    pages.push(normalized);
  }
  return { pages, skippedByRobots, overLimitPageCount, overLimitUrls, discoveryCandidateUrls };
}

const PAGES_PER_TEMPLATE = 2;

/** Sibling pages such as /blog/a and /blog/b are built from one template. */
function pageTemplate(url: string): string {
  const parts = urlPathTemplate(new URL(url).pathname).split("/").filter(Boolean);
  return parts.length < 2 ? parts.join("/") : `${parts[0]}/*`;
}

function selectStructuredPages(input: {
  origin: string;
  startUrl: string;
  candidates: string[];
  allows: (pathname: string) => boolean;
  limit: number;
  checkedLastTime: readonly string[];
  topNav: readonly string[];
}): ReturnType<typeof selectScanPages> {
  const all = selectScanPages({ ...input, limit: Number.MAX_SAFE_INTEGER });
  const key = (url: string) => url.replace(/\/$/, "");
  const checked = new Set(input.checkedLastTime.map(key));
  const topNav = new Set(input.topNav.map((url) => normalizeDiscoveryUrl(url, input.startUrl) ?? url));
  const perTemplate = new Map<string, number>();
  const startPage = normalizeDiscoveryUrl(input.startUrl, input.startUrl);
  const ranked = all.pages.map((url, found) => {
    const priority = url === startPage ? PAGE_PRIORITY.home : pagePriority(url, topNav);
    const template = pageTemplate(url);
    const siblings = perTemplate.get(template) ?? 0;
    perTemplate.set(template, siblings + 1);
    // Content collections are already sampled, so this only holds back other look-alike pages.
    const repeat =
      siblings >= PAGES_PER_TEMPLATE && priority > PAGE_PRIORITY.conversion && priority < PAGE_PRIORITY.contentSample;
    // The home page stays first; after it, pages the last scan did not reach go ahead of the rest.
    const rank = [priority === PAGE_PRIORITY.home ? 0 : 1, checked.has(key(url)) ? 1 : 0, repeat ? 1 : 0, priority, found];
    return { url, rank };
  });
  ranked.sort((a, b) => {
    const at = a.rank.findIndex((value, index) => value !== b.rank[index]);
    return at < 0 ? 0 : a.rank[at]! - b.rank[at]!;
  });
  const ordered = ranked.map((row) => row.url);
  const overLimit = ordered.slice(input.limit);
  return {
    ...all,
    pages: ordered.slice(0, input.limit),
    overLimitPageCount: overLimit.length,
    overLimitUrls: overLimit.slice(0, 25),
  };
}

function selectLoggedInPrioritizedScanPages(
  input: {
    origin: string;
    startUrl: string;
    candidates: string[];
    allows: (pathname: string) => boolean;
    denyPathFragments?: readonly string[];
    excludeLoginPath?: string | null;
    pinUrls?: string[];
  },
  limit: number,
): {
  pages: string[];
  skippedByRobots: string[];
  overLimitPageCount: number;
  overLimitUrls: string[];
  discoveryCandidateUrls: string[];
} {
  const skippedByRobots: string[] = [];
  const overLimitUrls: string[] = [];
  const seen = new Set<string>();
  const allowedUrls: string[] = [];

  const consider = (raw: string) => {
    const normalized = normalizeDiscoveryUrl(raw, input.startUrl);
    if (!normalized || seen.has(normalized)) return;
    let url: URL;
    try {
      url = new URL(normalized);
    } catch {
      return;
    }
    if (url.origin !== input.origin) return;
    seen.add(normalized);
    if (isDeniedScanPageUrl(normalized, input.denyPathFragments)) return;
    if (input.excludeLoginPath && pathnameOnLoginPath(url.pathname, input.excludeLoginPath)) return;
    if (!input.allows(url.pathname)) {
      skippedByRobots.push(normalized);
      return;
    }
    allowedUrls.push(normalized);
  };

  for (const raw of input.candidates) consider(raw);
  for (const pin of input.pinUrls ?? []) consider(pin);

  const sample = createPageSampler();
  const worthChecking = allowedUrls.filter(sample);
  const ranked = rankLoggedInScanCandidates({ startUrl: input.startUrl, urls: worthChecking });
  const pages: string[] = [];
  const pinned = new Set<string>();

  const tryAdd = (normalized: string) => {
    if (pages.length >= limit) {
      if (overLimitUrls.length < 25) overLimitUrls.push(normalized);
      return false;
    }
    if (pages.includes(normalized)) return true;
    pages.push(normalized);
    return true;
  };

  for (const raw of input.pinUrls ?? []) {
    const normalized = normalizeDiscoveryUrl(raw, input.startUrl);
    if (!normalized || pinned.has(normalized)) continue;
    pinned.add(normalized);
    if (!worthChecking.includes(normalized)) continue;
    tryAdd(normalized);
  }

  let overLimitPageCount = 0;
  for (const row of ranked) {
    if (pinned.has(row.url) && pages.includes(row.url)) continue;
    if (pages.includes(row.url)) continue;
    if (pages.length >= limit) {
      overLimitPageCount += 1;
      if (overLimitUrls.length < 25) overLimitUrls.push(row.url);
      continue;
    }
    pages.push(row.url);
  }

  return { pages, skippedByRobots, overLimitPageCount, overLimitUrls, discoveryCandidateUrls: allowedUrls };
}

export type TextFetch = (
  url: string,
) => Promise<
  | {
      ok: true;
      status: number;
      body: string;
      contentType: string | null;
      finalUrl: string;
      tlsValidTo?: string | null;
    }
  | { ok: false; code: string; message: string }
>;

export function requestDelayMs(crawlDelaySeconds: number | null, minimum = MIN_REQUEST_DELAY_MS): number {
  const fromRobots = crawlDelaySeconds == null ? 0 : Math.round(crawlDelaySeconds * 1000);
  return Math.max(minimum, fromRobots);
}

export async function discoverScanTargets(input: {
  startUrl: string;
  origin: string;
  fetchText: TextFetch;
  pause: (ms: number) => Promise<void>;
  limit?: number;
  minDelayMs?: number;
  /** Verified logged-in discovery: read landing HTML and sitemap without robots disallow filtering. */
  ignoreRobotsDisallow?: boolean;
  prioritizeLoggedInAppRoutes?: boolean;
  /** Choose pages from nav, header, sidebar and footer first, then a couple per page template. */
  structureFirst?: boolean;
  /** Pages an earlier scan of this site already checked, so the others go first. */
  checkedLastTime?: readonly string[];
}): Promise<
  | {
      ok: true;
      pages: string[];
      skippedByRobots: string[];
      overLimitPageCount: number;
      overLimitUrls: string[];
      discoveryCandidateUrls?: string[];
      resolvedOrigin?: string;
      delayMs: number;
      robotsBlocked: boolean;
      robotsText: string;
      tlsValidTo: string | null;
    }
  | { ok: false; code: string; message: string }
> {
  let scanOrigin = input.origin;
  const robotsUrl = new URL("/robots.txt", scanOrigin).toString();
  const robotsResponse = await input.fetchText(robotsUrl);
  if (!robotsResponse.ok) return robotsResponse;
  const robotsMissing = robotsResponse.status === 404 || robotsResponse.status === 410;
  const robotsText = robotsMissing ? "" : robotsResponse.body;
  if (!robotsMissing && robotsResponse.status >= 400) {
    return { ok: false, code: "robots", message: "robots.txt could not be read, so the scan did not run." };
  }
  let tlsValidTo = robotsResponse.tlsValidTo ?? null;
  const policy = robotsMissing ? parseRobots("") : parseRobots(robotsResponse.body);
  const allows = input.ignoreRobotsDisallow
    ? () => true
    : (pathname: string) => robotsAllows(pathname, policy);
  const delayMs = requestDelayMs(policy.crawlDelaySeconds, input.minDelayMs ?? MIN_REQUEST_DELAY_MS);
  let startPath: string;
  try {
    startPath = new URL(input.startUrl).pathname || "/";
  } catch {
    return { ok: false, code: "invalid_url", message: "URL is not valid." };
  }
  if (!input.ignoreRobotsDisallow && !allows(startPath)) {
    return {
      ok: true,
      pages: [],
      skippedByRobots: [input.startUrl],
      overLimitPageCount: 0,
      overLimitUrls: [],
      delayMs,
      robotsBlocked: true,
      robotsText,
      tlsValidTo,
    };
  }

  // Unless the site asks for a slow crawl, the homepage and sitemaps are fetched side by side.
  const politely = async <T>(tasks: Array<() => Promise<T>>): Promise<T[]> => {
    if (policy.crawlDelaySeconds == null) {
      await input.pause(delayMs);
      return Promise.all(tasks.map((task) => task()));
    }
    const results: T[] = [];
    for (const task of tasks) {
      await input.pause(delayMs);
      results.push(await task());
    }
    return results;
  };

  const sitemapTargets = sitemapTargetsFor(policy, input.origin, allows).slice(0, 3);
  const [home, ...sitemaps] = await politely(
    [input.startUrl, ...sitemapTargets].map((url) => () => input.fetchText(url)),
  );
  if (!home!.ok) return home!;
  if (home!.tlsValidTo) tlsValidTo = home!.tlsValidTo;
  try {
    const finalOrigin = new URL(home!.finalUrl).origin;
    if (samePublicScanSite(finalOrigin, scanOrigin)) {
      scanOrigin = finalOrigin;
    }
  } catch {
    // keep scanOrigin
  }
  const homeHtml = looksLikeHtml(home!.contentType, home!.body) ? home!.body : "";
  const candidates = [input.startUrl, ...extractAnchors(homeHtml).map((anchor) => anchor.href)];
  // The homepage may have moved to another host of the same site, where its sitemap lives.
  if (scanOrigin !== input.origin && allows("/sitemap.xml")) {
    const moved = new URL("/sitemap.xml", scanOrigin).toString();
    if (!sitemapTargets.includes(moved)) sitemaps.push(...(await politely([() => input.fetchText(moved)])));
  }

  const sitemapPages: string[] = [];
  const nestedUrls: string[] = [];
  for (const sitemap of sitemaps) {
    if (!sitemap.ok || sitemap.status >= 400) continue;
    const locs = sitemapLocs(sitemap.body);
    if (!isSitemapIndex(sitemap.body)) {
      sitemapPages.push(...locs);
      continue;
    }
    for (const child of locs.slice(0, 2)) {
      const childUrl = normalizeDiscoveryUrl(child, scanOrigin);
      if (childUrl) nestedUrls.push(childUrl);
    }
  }
  if (nestedUrls.length > 0) {
    for (const nested of await politely(nestedUrls.map((url) => () => input.fetchText(url)))) {
      if (nested.ok && nested.status < 400) sitemapPages.push(...sitemapLocs(nested.body));
    }
  }
  candidates.push(...sitemapPages);
  const loggedInDiscovery = input.prioritizeLoggedInAppRoutes === true;
  const discoveryLimit = input.limit ?? (loggedInDiscovery ? LOGGED_IN_DISCOVERY_CANDIDATE_LIMIT : SCAN_PAGE_LIMIT);
  const shellPins =
    loggedInDiscovery && homeHtml ? extractLoggedInShellPinUrls(homeHtml, scanOrigin) : [];
  const pinUrls = loggedInDiscovery ? [input.startUrl, ...shellPins] : undefined;
  const selected =
    input.structureFirst && !loggedInDiscovery
      ? selectStructuredPages({
          origin: scanOrigin,
          startUrl: input.startUrl,
          candidates: [
            input.startUrl,
            ...(homeHtml ? extractLoggedInShellPinUrls(homeHtml, scanOrigin, PUBLIC_STRUCTURE_TAG_PATTERN) : []),
            ...candidates,
          ],
          allows,
          limit: discoveryLimit,
          checkedLastTime: input.checkedLastTime ?? [],
          topNav: homeHtml ? extractLoggedInShellPinUrls(homeHtml, scanOrigin, TOP_NAV_TAG_PATTERN) : [],
        })
      : selectScanPages({
          origin: scanOrigin,
          startUrl: input.startUrl,
          candidates,
          allows,
          limit: discoveryLimit,
          prioritizeLoggedInAppRoutes: input.prioritizeLoggedInAppRoutes,
          pinUrls,
        });
  const resolvedOrigin = scanOrigin !== input.origin ? scanOrigin : undefined;
  return {
    ok: true,
    ...selected,
    resolvedOrigin,
    delayMs,
    robotsBlocked: selected.pages.length === 0,
    robotsText,
    tlsValidTo,
  };
}

function looksLikeHtml(contentType: string | null, body: string): boolean {
  if (contentType && /html|xml|text\/plain/i.test(contentType)) return true;
  if (!contentType) return /<html|<a\b/i.test(body.slice(0, 500));
  return false;
}

function sitemapTargetsFor(policy: RobotsPolicy, origin: string, allows: (pathname: string) => boolean): string[] {
  const targets: string[] = [];
  const push = (raw: string) => {
    const normalized = normalizeDiscoveryUrl(raw, origin);
    if (!normalized || targets.includes(normalized)) return;
    targets.push(normalized);
  };
  for (const listed of policy.sitemaps) push(listed);
  if (allows("/sitemap.xml")) push(new URL("/sitemap.xml", origin).toString());
  return targets;
}

export type ScanProblemKind =
  | "layout"
  | "contrast"
  | "console"
  | "request"
  | "link"
  | "secret"
  | "launch"
  | "journey";

export type ScanProblem = {
  id: string;
  kind: ScanProblemKind;
  description: string;
  severity: Severity;
  viewport: string | null;
  screenshot: string | null;
  fingerprint: string;
  ruleId: string;
  element: string | null;
  highlightBox?: { x: number; y: number; width: number; height: number } | null;
  elementAccessibleName?: string | null;
  elementRole?: string | null;
  contrastForeground?: string | null;
  contrastBackground?: string | null;
  contrastMeasuredRatio?: number | null;
  contrastMinimumRatio?: number | null;
  plainTitle?: string;
  plainWhere?: string;
  plainMeasured?: string | null;
  plainExplanation?: string;
  plainFix?: string;
  occurrenceSummary?: string | null;
  /** Filled when the same fingerprint was seen on multiple scanned pages. */
  occurrencePages?: Array<{ url: string; title: string }>;
  /** rule = deterministic checks; ai = vision model (lower confidence). */
  findingSource?: "rule" | "ai";
  confidenceLevel?: "high" | "medium" | "low";
  confidenceReason?: string | null;
  /** When false, contrast is treated as a possible issue rather than a confirmed defect. */
  contrastMeasurable?: boolean;
  /** Short webm after second-pass confirmation; persisted as lqscanrec:<id>. */
  recording?: string | null;
  rechecked?: boolean;
};

function highlightBoxForSelector(
  capture: PublicPageCapture | undefined,
  selector: string | null,
): { x: number; y: number; width: number; height: number } | null {
  if (!capture || !selector) return null;
  const measured = capture.elementHighlightBoxes?.find((item) => item.element === selector);
  if (measured && measured.width >= 1 && measured.height >= 1) {
    return { x: measured.x, y: measured.y, width: measured.width, height: measured.height };
  }
  const exact = capture.boxes.find((item) => item.selector === selector);
  if (exact && exact.width >= 1 && exact.height >= 1) {
    return { x: exact.x, y: exact.y, width: exact.width, height: exact.height };
  }
  const fuzzy = capture.boxes.find(
    (item) =>
      item.selector.includes(selector) ||
      selector.includes(item.selector) ||
      (item.id && selector.includes(item.id)),
  );
  if (!fuzzy || fuzzy.width < 1 || fuzzy.height < 1) return null;
  return { x: fuzzy.x, y: fuzzy.y, width: fuzzy.width, height: fuzzy.height };
}

export type ScanPageResult = {
  url: string;
  title: string;
  problems: ScanProblem[];
  /** Bytes extracted once for stripState; not stored on public_scan_runs.pages JSON. */
  screenshotShots?: import("./scan-screenshot-media").PendingScanShot[];
};

export type BrokenLink = {
  url: string;
  status: number;
  text: string;
  from: string;
};

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function sameOriginUrl(raw: string, base: string): string | null {
  let url: URL;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
    url = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.origin !== baseUrl.origin) return null;
  url.hash = "";
  return url.toString();
}

export function collectLinkTargets(
  captures: PublicPageCapture[],
  scannedPages: string[],
): Array<{ url: string; text: string; from: string }> {
  const scanned = new Set(scannedPages.map((page) => normalizeDiscoveryUrl(page, page) ?? page));
  const seen = new Set<string>();
  const targets: Array<{ url: string; text: string; from: string }> = [];
  for (const capture of captures) {
    for (const link of capture.links) {
      const absolute = sameOriginUrl(link.href, capture.finalUrl || capture.url);
      if (!absolute) continue;
      const normalized = normalizeDiscoveryUrl(absolute, capture.url) ?? absolute;
      if (scanned.has(normalized) || seen.has(normalized)) continue;
      seen.add(normalized);
      targets.push({ url: absolute, text: link.text, from: capture.url });
      if (targets.length >= SCAN_LINK_LIMIT) return targets;
    }
  }
  return targets;
}

function findingAppliesToPage(finding: CaptureSecretFinding, pageUrl: string): boolean {
  const key = normalizeDiscoveryUrl(pageUrl, pageUrl) ?? pageUrl;
  return finding.locations.some((loc) => {
    const locKey = normalizeDiscoveryUrl(loc.assetUrl, loc.assetUrl) ?? loc.assetUrl;
    return locKey === key || loc.assetUrl === pageUrl;
  });
}

function describeSecretFinding(finding: CaptureSecretFinding): string {
  const label = finding.keyType.replace(/_/g, " ");
  const loc = finding.locations[0];
  const thirdParty = finding.locations.some((item) => item.thirdParty);
  const where = loc
    ? thirdParty
      ? `in a script from another site (${loc.kind}, ${displayUrl(loc.assetUrl)}, line ${loc.line})`
      : `in ${loc.kind} at ${displayUrl(loc.assetUrl)} (line ${loc.line}, offset ${loc.offset})${
          loc.sourceFile ? `, source file ${loc.sourceFile}` : ""
        }`
    : "in public code";
  const extra =
    finding.locations.length > 1 ? ` Also seen in ${finding.locations.length - 1} other place(s).` : "";
  return `${label} (${finding.masked}) was found ${where}. ${finding.remediation}${extra}`;
}

export function secretProblemsFromFindings(
  findings: CaptureSecretFinding[],
  pageIndex: number,
  pageUrl: string,
  desktopCapture: PublicPageCapture | undefined,
): ScanProblem[] {
  return findings
    .filter((finding) => findingAppliesToPage(finding, pageUrl))
    .map((finding, index) => ({
      id: `p${pageIndex}-secret-${index}`,
      kind: "secret" as const,
      description: describeSecretFinding(finding),
      severity: finding.severity,
      viewport: null,
      screenshot: screenshotOf(desktopCapture),
      ruleId: finding.ruleId,
      element: finding.masked,
      fingerprint: findingFingerprint({
        kind: "secret",
        routePattern: "/",
        ruleId: finding.ruleId,
        element: finding.keyType,
        message: finding.hash,
      }),
    }));
}

function asLaunchScanProblem(problem: LaunchProblem): ScanProblem {
  return { ...problem, kind: "launch" };
}

export type PublicPageCheckContext = {
  pageUrls: string[];
  titleByPage: Map<string, string>;
  duplicateTitleByUrl: Map<string, LaunchProblem>;
  capturesByUrl: Map<string, PublicPageCapture[]>;
  siteTextSamples: string[];
};

export function buildPublicPageCheckContext(
  pages: string[],
  captures: PublicPageCapture[],
): PublicPageCheckContext {
  const capturesByUrl = new Map<string, PublicPageCapture[]>();
  for (const capture of captures) {
    const key = normalizeDiscoveryUrl(capture.url, capture.url) ?? capture.url;
    const list = capturesByUrl.get(key) ?? [];
    list.push(capture);
    capturesByUrl.set(key, list);
  }
  const titleByPage = new Map<string, string>();
  for (const page of pages) {
    const key = normalizeDiscoveryUrl(page, page) ?? page;
    const pageCaptures = capturesByUrl.get(key) ?? [];
    const desktop = pageCaptures.find((capture) => capture.viewport.label === "desktop") ?? pageCaptures[0];
    const fromHead = desktop?.head?.title?.trim();
    const fallback = desktop?.title?.trim();
    titleByPage.set(page, fromHead || fallback || "");
  }
  const duplicateTitleByUrl = new Map(
    launchDuplicateTitleProblems(pages, titleByPage).map((entry) => [entry.pageUrl, entry.problem]),
  );
  const siteTextSamples: string[] = [];
  for (const captureList of capturesByUrl.values()) {
    const desktop = captureList.find((c) => c.viewport.label === "desktop") ?? captureList[0];
    if (!desktop) continue;
    for (const box of desktop.boxes) {
      if (box.text?.trim()) siteTextSamples.push(box.text.trim());
    }
  }
  return { pageUrls: pages, titleByPage, duplicateTitleByUrl, capturesByUrl, siteTextSamples };
}

/** Explorer entry: one URL's viewports, no extra HTTP. */
export function analyzePublicPageFromCaptures(input: {
  pageUrl: string;
  pageIndex: number;
  context: PublicPageCheckContext;
  brokenLinks: BrokenLink[];
  secretFindings?: CaptureSecretFinding[];
  interactionDedupeKeys?: Set<string>;
  denyPathFragments?: readonly string[];
}): ScanPageResult {
  const key = normalizeDiscoveryUrl(input.pageUrl, input.pageUrl) ?? input.pageUrl;
  const captures = input.context.capturesByUrl.get(key) ?? [];
  return analyzePublicPageWithCaptures({
    page: input.pageUrl,
    pageIndex: input.pageIndex,
    captures,
    duplicateTitleByUrl: input.context.duplicateTitleByUrl,
    siteTextSamples: input.context.siteTextSamples,
    brokenLinks: input.brokenLinks,
    secretFindings: input.secretFindings,
    interactionDedupeKeys: input.interactionDedupeKeys,
    denyPathFragments: input.denyPathFragments,
  });
}

export function analyzeCapturedPublicPages(input: {
  pages: string[];
  captures: PublicPageCapture[];
  brokenLinks: BrokenLink[];
  secretFindings?: CaptureSecretFinding[];
  denyPathFragments?: readonly string[];
  interactionDedupeKeys?: Set<string>;
}): ScanPageResult[] {
  const context = buildPublicPageCheckContext(input.pages, input.captures);
  const interactionDedupeKeys = input.interactionDedupeKeys ?? new Set<string>();
  const denyPathFragments = input.denyPathFragments ?? DEFAULT_DENY_PATH_FRAGMENTS;
  return input.pages.map((page, pageIndex) =>
    analyzePublicPageWithCaptures({
      page,
      pageIndex,
      captures: context.capturesByUrl.get(normalizeDiscoveryUrl(page, page) ?? page) ?? [],
      duplicateTitleByUrl: context.duplicateTitleByUrl,
      siteTextSamples: context.siteTextSamples,
      brokenLinks: input.brokenLinks,
      secretFindings: input.secretFindings,
      interactionDedupeKeys,
      denyPathFragments,
    }),
  );
}

export function problemsFromCaptures(input: {
  pages: string[];
  captures: PublicPageCapture[];
  brokenLinks: BrokenLink[];
  secretFindings?: CaptureSecretFinding[];
  denyPathFragments?: readonly string[];
  interactionDedupeKeys?: Set<string>;
}): ScanPageResult[] {
  return analyzeCapturedPublicPages(input);
}

function analyzePublicPageWithCaptures(input: {
  page: string;
  pageIndex: number;
  captures: PublicPageCapture[];
  duplicateTitleByUrl: Map<string, LaunchProblem>;
  siteTextSamples: string[];
  brokenLinks: BrokenLink[];
  secretFindings?: CaptureSecretFinding[];
  interactionDedupeKeys?: Set<string>;
  denyPathFragments?: readonly string[];
}): ScanPageResult {
  const { page, pageIndex } = input;
  const captures = input.captures;
    const title = captures.find((capture) => capture.title.trim())?.title.trim() || page;
    const desktop = captures.find((capture) => capture.viewport.label === "desktop") ?? captures[0];
    const mobile = captures.find((capture) => capture.viewport.label === "mobile");
    const secrets = input.secretFindings ?? [];
    const pageSecrets =
      secrets.length > 0
        ? secretProblemsFromFindings(
            secrets.filter(
              (finding) => pageIndex === 0 || findingAppliesToPage(finding, page),
            ),
            pageIndex,
            page,
            desktop,
          )
        : [];
    const launchPage =
      desktop?.head != null
        ? launchProblemsForPage(
            pageIndex,
            page,
            desktop.head,
            desktop?.title ?? "",
            desktop.documentHeadersEvaluated !== false,
          ).map((item) => {
            const withShot = { ...item, screenshot: screenshotOf(desktop) };
            return asLaunchScanProblem(withShot);
          })
        : [];
    const duplicate = input.duplicateTitleByUrl.get(page);
    const captureExtras = launchCaptureExtrasProblems(pageIndex, page, desktop, mobile).map((item) => {
      const withShot = { ...item, screenshot: screenshotOf(desktop) };
      return asLaunchScanProblem(withShot);
    });
    const engineLaunchExtras = [
      ...securityHeaderProblemsFromCapture(pageIndex, page, desktop).map((item) =>
        asLaunchScanProblem({ ...item, screenshot: screenshotOf(desktop) }),
      ),
      ...corsProblems(
        pageIndex,
        page,
        (desktop?.corsWarnings ?? []).map((warning) => ({
          url: warning.url,
          ruleId: warning.ruleId,
          severity: "medium" as const,
          summary: warning.summary,
          evidence: warning.evidence,
          fingerprintTarget: warning.ruleId,
        })),
      ).map((item) => asLaunchScanProblem({ ...item, screenshot: screenshotOf(desktop) })),
      ...platformConfigProblems(
        pageIndex,
        page,
        (desktop?.platformReviews ?? []).map((review) => ({
          ruleId: review.ruleId,
          severity: review.severity,
          disposition: "needs_review" as const,
          title: review.summary,
          summary: review.summary,
          evidence: review.evidence,
          fingerprintTarget: review.fingerprintTarget,
        })),
      ).map((item) => asLaunchScanProblem({ ...item, screenshot: screenshotOf(desktop) })),
      ...formSecurityProblems(
        pageIndex,
        page,
        desktop?.formSecurity ?? { insecureFormActions: [], passwordAutocomplete: [] },
      ).map((item) => asLaunchScanProblem({ ...item, screenshot: screenshotOf(desktop) })),
    ];
    const launchExtras = duplicate
      ? [
          ...launchPage,
          ...captureExtras,
          ...engineLaunchExtras,
          asLaunchScanProblem({ ...duplicate, screenshot: screenshotOf(desktop) }),
        ]
      : [...launchPage, ...captureExtras, ...engineLaunchExtras];
    const axeProblems = captures.flatMap((capture) =>
      axeScanProblems({
        pageIndex,
        pageUrl: page,
        viewportPhrase: viewportPhrase(capture.viewport),
        violations: capture.axeViolations ?? [],
        screenshot: screenshotOf(capture),
      }).map((problem) => ({
        ...problem,
        highlightBox: highlightBoxForSelector(capture, problem.element),
      })),
    );
    const vitalProblems: ScanProblem[] = captures.flatMap((capture) => {
      if (!capture.webVitals) return [];
      return webVitalIssues(capture.webVitals, capture.viewport.label).map((issue, index) => ({
        id: `p${pageIndex}-vital-${index}`,
        kind: "launch" as const,
        description: `${issue.summary} ${issue.evidence}`,
        severity: issue.severity,
        viewport: viewportPhrase(capture.viewport),
        screenshot: screenshotOf(capture),
        ruleId: issue.ruleId,
        element: issue.fingerprintTarget,
        fingerprint: findingFingerprint({
          kind: "launch",
          routePattern: normalizeRoute(page),
          ruleId: issue.ruleId,
          element: issue.fingerprintTarget,
          message: issue.evidence,
        }),
      }));
    });
    const desktopForInteraction =
      captures.find((capture) => capture.viewport.label === "desktop") ?? captures[0];
    const interactionProblems =
      desktopForInteraction?.interactionChecks && desktopForInteraction.interactionChecks.length > 0
        ? interactionProblemsFromChecks({
            pageIndex,
            pageUrl: page,
            pageTitle: title,
            checks: desktopForInteraction.interactionChecks,
            screenshot: screenshotOf(desktopForInteraction),
            dedupeKeys: input.interactionDedupeKeys ?? new Set(),
            denyPathFragments: input.denyPathFragments,
          })
        : [];

    const documentIsHttps = (desktop?.finalUrl || page).startsWith("https:");
    const humanRules = humanRuleProblemsForPage({
      pageIndex,
      pageUrl: page,
      pageTitle: title,
      captures,
      siteTextSamples: input.siteTextSamples,
      documentIsHttps,
    });
    const problems = [
      ...interactionProblems,
      ...humanRules,
      ...visualProblems(captures, pageIndex, page),
      ...consoleProblems(captures, pageIndex, page),
      ...requestProblems(captures, pageIndex, page),
      ...linkProblems(input.brokenLinks.filter((link) => samePage(link.from, page)), captures, pageIndex, page),
      ...pageSecrets,
      ...axeProblems,
      ...vitalProblems,
      ...launchExtras,
    ].filter(
      (problem) =>
        !isSuppressedFinding({ ruleId: problem.ruleId, description: problem.description, pageUrl: page }),
    );
    problems.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const attached = preferElementCrops(problems, captures);
  const withScreenshots = attachScreenshotReasons(attached.problems, captures);
  const presented = finalizePublicScanProblems(applyConfidenceToProblems(withScreenshots), title, page);
  return {
    url: page,
    title,
    problems: presented,
    screenshotShots: attached.shots,
  };
}

/** Pages where the runner returned no head metadata cannot run launch page rules. */
export function launchHeadNotCheckedLines(pages: string[], captures: PublicPageCapture[]): string[] {
  const lines: string[] = [];
  const byUrl = new Map<string, PublicPageCapture[]>();
  for (const capture of captures) {
    const key = normalizeDiscoveryUrl(capture.url, capture.url) ?? capture.url;
    const list = byUrl.get(key) ?? [];
    list.push(capture);
    byUrl.set(key, list);
  }
  for (const page of pages) {
    const key = normalizeDiscoveryUrl(page, page) ?? page;
    const pageCaptures = byUrl.get(key) ?? [];
    if (pageCaptures.length === 0) continue;
    const desktop = pageCaptures.find((capture) => capture.viewport.label === "desktop") ?? pageCaptures[0];
    if (!desktop || desktop.head != null) continue;
    let path = page;
    try {
      path = new URL(page).pathname || "/";
    } catch {
      // keep full url
    }
    lines.push(`Launch basics on ${path}: page head metadata was not available.`);
  }
  return lines;
}

function samePage(left: string, right: string): boolean {
  return (normalizeDiscoveryUrl(left, left) ?? left) === (normalizeDiscoveryUrl(right, right) ?? right);
}

function screenshotOf(capture: PublicPageCapture | undefined): string | null {
  if (!capture?.screenshotBase64) return null;
  const raw = capture.screenshotBase64.replace(/\s/g, "");
  if (!raw || raw.length > 700_000) return null;
  return `data:image/jpeg;base64,${raw}`;
}

export function publicScanScreenshotUnavailableReason(capture: PublicPageCapture | undefined): string | null {
  if (!capture) return "No browser capture was available for this viewport.";
  const screenshotFailed = capture.failedRequests?.find((request) =>
    (request.error ?? "").includes(PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE),
  );
  if (screenshotFailed) return PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE;
  if (capture.screenshotBase64) {
    const raw = capture.screenshotBase64.replace(/\s/g, "");
    if (raw.length > 700_000) {
      return "Screenshot omitted because the image was too large to store.";
    }
  }
  if (!capture.screenshotBase64?.trim()) {
    return "No screenshot was captured for this page.";
  }
  return null;
}

/** Page screenshots stay full-size; every finding shares the page lqshot ref. */
export function preferElementCrops(
  problems: ScanProblem[],
  captures: PublicPageCapture[],
  options?: { scanId?: string },
): import("./finding-screenshot-attach").AttachScanScreenshotsResult {
  return attachScanFindingScreenshots(problems, captures, options);
}

function attachScreenshotReasons(problems: ScanProblem[], captures: PublicPageCapture[]): ScanProblem[] {
  const desktop = captures.find((capture) => capture.viewport.label === "desktop") ?? captures[0];
  return problems.map((problem) => {
    if (isNonVisualScanFinding(problem)) return problem;
    if (problem.screenshot) return problem;
    const viewportCapture =
      captures.find((capture) => viewportPhrase(capture.viewport) === problem.viewport) ?? desktop;
    const reason = publicScanScreenshotUnavailableReason(viewportCapture);
    if (!reason || problem.description.includes(reason)) return problem;
    return {
      ...problem,
      description: `${problem.description} Screenshot unavailable: ${reason}`,
    };
  });
}

function viewportPhrase(viewport: { label: string; width: number; height: number }): string {
  if (viewport.label === "mobile") return "Chromium emulating an iPhone 13";
  return `Desktop (${viewport.width}×${viewport.height})`;
}

function visualProblems(captures: PublicPageCapture[], pageIndex: number, pageUrl: string): ScanProblem[] {
  const visualCaptures: VisualCapture[] = captures.map((capture) => ({
    url: capture.finalUrl || capture.url,
    title: capture.title || "Untitled page",
    viewport: capture.viewport,
    deviceScale: 1,
    browser: "chromium",
    build: "public-scan",
    stateKey: capture.url,
    screenshotBase64: null,
    masks: [],
    boxes: capture.boxes,
    layoutMetrics: capture.layout ?? null,
    formValues: {},
    authorized: true,
    fixture: false,
  }));
  const routePattern = normalizeRoute(pageUrl);
  const visual = scanVisualIssues(visualCaptures);
  const seenFingerprints = new Set<string>();
  const deduped = visual.filter((issue) => {
    const kind: ScanProblemKind = issue.sourceRule === "contrast" ? "contrast" : "layout";
    const description = issue.description;
    const fp = siteWideScanFingerprint({
      kind,
      ruleId: issue.sourceRule,
      element: issue.selector,
      message: description,
    });
    if (seenFingerprints.has(fp)) return false;
    seenFingerprints.add(fp);
    return true;
  });
  return deduped.map((issue, index) => {
    const capture = captures.find((item) => item.viewport.label === issue.viewportLabel);
    const kind: ScanProblemKind = issue.sourceRule === "contrast" ? "contrast" : "layout";
    const description = issue.description;
    const viewport = capture
      ? viewportPhrase(capture.viewport)
      : viewportPhrase({
          label: issue.viewportLabel,
          width: issue.viewportWidth,
          height: issue.viewportHeight,
        });
    return {
      id: `p${pageIndex}-${kind}-${index}`,
      kind,
      description,
      severity: issue.severity,
      viewport,
      screenshot: screenshotOf(capture),
      ruleId: issue.sourceRule,
      element: issue.selector,
      fingerprint: siteWideScanFingerprint({
        kind,
        ruleId: issue.sourceRule,
        element: issue.selector,
        message: description,
      }),
      highlightBox: highlightBoxForSelector(capture, issue.selector),
      elementAccessibleName: issue.accessibleName ?? null,
      elementRole: issue.accessibleRole ?? null,
      contrastForeground: issue.foreground ?? null,
      contrastBackground: issue.background ?? null,
      contrastMeasuredRatio: issue.measuredRatio ?? null,
      contrastMinimumRatio: issue.minimumRatio ?? null,
      contrastMeasurable: kind === "contrast",
    };
  });
}

function isNonReportableConsoleError(text: string): boolean {
  return isIgnorablePublicScanConsoleError(text);
}

function consoleProblems(captures: PublicPageCapture[], pageIndex: number, pageUrl: string): ScanProblem[] {
  const grouped = new Map<string, PublicPageCapture[]>();
  for (const capture of captures) {
    for (const error of capture.consoleErrors) {
      const text = redactSignal(error);
      if (!text || isNonReportableConsoleError(text)) continue;
      const list = grouped.get(text) ?? [];
      list.push(capture);
      grouped.set(text, list);
    }
  }
  return [...grouped.entries()].slice(0, 8).map(([text, seen], index) => {
    const description = `The browser console reported an error: ${text}`;
    return {
      id: `p${pageIndex}-console-${index}`,
      kind: "console" as const,
      description,
      severity: "high" as const,
      viewport: joinViewports(seen),
      screenshot: screenshotOf(seen[0]),
      ruleId: "console",
      element: null,
      fingerprint: siteWideScanFingerprint({
        kind: "console",
        ruleId: "console",
        element: null,
        message: text,
      }),
    };
  });
}

function requestProblems(captures: PublicPageCapture[], pageIndex: number, pageUrl: string): ScanProblem[] {
  const grouped = new Map<string, { url: string; capture: PublicPageCapture; status: number | null; error: string | null }>();
  for (const capture of captures) {
    for (const failed of capture.failedRequests) {
      if (
        isIgnorablePublicScanFailedRequest({
          url: failed.url,
          status: failed.status,
          error: failed.error,
          pageUrl: capture.url,
        })
      ) {
        continue;
      }
      const key = `${failed.status ?? "none"} ${failed.url} ${failed.error ?? ""}`;
      if (!grouped.has(key)) grouped.set(key, { url: failed.url, capture, status: failed.status, error: failed.error });
    }
  }
  return [...grouped.values()].slice(0, 12).map((failed, index) => {
    const target = displayUrl(failed.url) || "a request";
    const description =
      failed.status != null
        ? `A request for ${target} failed with status ${failed.status}.`
        : failed.error && failed.error !== "The request failed."
          ? failed.error
          : `A request for ${target} failed before a response arrived.`;
    const botBlocked =
      failed.status === 401 ||
      failed.status === 403 ||
      failed.status === 429 ||
      failed.status === 999;
    const severity: Severity =
      failed.error === PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE || botBlocked
        ? "low"
        : failed.status != null && failed.status < 500
          ? "medium"
          : "high";
    const statusKey = failed.status != null ? String(failed.status) : failed.error ?? "failed";
    return {
      id: `p${pageIndex}-request-${index}`,
      kind: "request" as const,
      description,
      severity,
      viewport: viewportPhrase(failed.capture.viewport),
      screenshot: screenshotOf(failed.capture),
      ruleId: "request",
      element: failed.url,
      highlightBox: highlightBoxForSelector(failed.capture, failed.url),
      fingerprint: siteWideScanFingerprint({
        kind: "request",
        ruleId: "request",
        element: failed.url,
        message: `${statusKey} ${failed.url}`,
      }),
    };
  });
}

function linkProblems(
  links: BrokenLink[],
  captures: PublicPageCapture[],
  pageIndex: number,
  pageUrl: string,
): ScanProblem[] {
  const desktop = captures.find((capture) => capture.viewport.label === "desktop") ?? captures[0];
  const routePattern = normalizeRoute(pageUrl);
  return links.map((link, index) => {
    const label = link.text.trim() || "A link";
    const severity: Severity = link.status >= 500 ? "high" : "medium";
    const description = `${label} points to ${displayUrl(link.url)}, which returned ${link.status}.`;
    const pageCapture =
      captures.find(
        (capture) =>
          capture.viewport.label === "desktop" && samePage(capture.url, link.from),
      ) ??
      captures.find((capture) => samePage(capture.url, link.from)) ??
      desktop;
    const viewport = pageCapture ? viewportPhrase(pageCapture.viewport) : null;
    return {
      id: `p${pageIndex}-link-${index}`,
      kind: "link" as const,
      description,
      severity,
      viewport,
      screenshot: screenshotOf(pageCapture),
      ruleId: "link",
      element: link.url,
      highlightBox: highlightBoxForSelector(pageCapture, link.url),
      fingerprint: findingFingerprint({
        kind: "link",
        routePattern,
        ruleId: "link",
        element: link.url,
        message: String(link.status),
      }),
    };
  });
}

function joinViewports(captures: PublicPageCapture[]): string {
  const phrases = [...new Map(captures.map((capture) => [capture.viewport.label, viewportPhrase(capture.viewport)])).values()];
  return phrases.join(" and ");
}

function displayUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.pathname}${url.search}`.slice(0, 180) || "/";
  } catch {
    return raw.slice(0, 180);
  }
}

export function scopeLine(count: number): string {
  return count === 1 ? "Checked 1 public page." : `Checked ${count} public pages.`;
}
