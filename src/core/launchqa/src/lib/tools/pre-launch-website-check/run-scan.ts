import type { PublicPageCapture } from "../../../../packages/contracts/src/scan";
import { assertResolvedAddresses, evaluateUrl } from "../../../../packages/policy/src/network";
import { buildFreePrelaunchReport } from "../../../../packages/qa/src/free-prelaunch";
import {
  discoverScanTargets,
  problemsFromCaptures,
  scopeLine,
  type ScanPageResult,
} from "../../../../packages/qa/src/site-scan";
import { brokenLinksForCaptures } from "@/lib/scan/link-check";
import { launchProblemToScanKind, runLaunchBasicsSiteChecks } from "@/lib/scan/launch-checks";
import type { PageCapturer } from "@/lib/scan/runner-client";
import { fetchPublic } from "../../../../packages/policy/src/public-fetch";
import { defaultResolver } from "../../../../packages/policy/src/verify";
import type { Resolver } from "../../../../packages/policy/src/network";
import type { PolicyDocument } from "../../../../packages/contracts/src/index";
import {
  PRELAUNCH_FETCH_MAX_BYTES,
  PRELAUNCH_FETCH_REDIRECT_LIMIT,
  PRELAUNCH_FETCH_TIMEOUT_MS,
  PRELAUNCH_PAGE_LIMIT,
} from "./constants";
import { prelaunchContactFormPagesFromCaptures } from "./contact-setup";

function desktopCaptures(captures: PublicPageCapture[]): PublicPageCapture[] {
  return captures.filter((capture) => capture.viewport.label === "desktop");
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

export function screenshotsForStartUrl(input: {
  siteUrl: string;
  captures: PublicPageCapture[];
}): { desktop: Buffer | null; mobile: Buffer | null } {
  const startKey = pageUrlKey(input.siteUrl);
  const decode = (capture: PublicPageCapture | undefined): Buffer | null => {
    if (!capture?.screenshotBase64) return null;
    const raw = capture.screenshotBase64.replace(/\s/g, "");
    try {
      return Buffer.from(raw, "base64");
    } catch {
      return null;
    }
  };
  const matchesStart = (capture: PublicPageCapture) =>
    pageUrlKey(capture.finalUrl) === startKey || pageUrlKey(capture.url) === startKey;
  const desktop = decode(input.captures.find((c) => c.viewport.label === "desktop" && matchesStart(c)));
  const mobile = decode(input.captures.find((c) => c.viewport.label === "mobile" && matchesStart(c)));
  return { desktop, mobile };
}

export type FreePrelaunchScanSnapshot = {
  pages: ScanPageResult[];
  siteProblems: ScanPageResult["problems"];
  contactFormPages: ReturnType<typeof prelaunchContactFormPagesFromCaptures>;
  discoveredPageUrls: string[];
};

export type FreePrelaunchScanSuccess = {
  ok: true;
  report: ReturnType<typeof buildFreePrelaunchReport>;
  screenshots: { desktop: Buffer | null; mobile: Buffer | null };
  snapshot: FreePrelaunchScanSnapshot;
};

export type FreePrelaunchScanFailure = { ok: false; message: string; partial?: FreePrelaunchScanSuccess };

export async function executeFreePrelaunchScan(input: {
  url: string;
  capture: PageCapturer;
  resolver?: Resolver;
  signal?: AbortSignal;
  now?: number;
  pageLimit?: number;
}): Promise<FreePrelaunchScanSuccess | FreePrelaunchScanFailure> {
  const mode = "public-staging";
  const verdict = evaluateUrl(input.url, { mode });
  if (!verdict.ok) return { ok: false, message: verdict.message };
  const resolver = input.resolver ?? defaultResolver;
  const resolved = await assertResolvedAddresses(verdict.url.hostname, mode, resolver);
  if (!resolved.ok) return { ok: false, message: resolved.message };

  const origin = verdict.url.origin;
  const fetchText = async (url: string) => {
    if (input.signal?.aborted) {
      return { ok: false as const, code: "aborted", message: "The check was stopped." };
    }
    const response = await fetchPublic({
      url,
      mode,
      resolver,
      sameOriginAs: origin,
      maxBytes: PRELAUNCH_FETCH_MAX_BYTES,
      timeoutMs: PRELAUNCH_FETCH_TIMEOUT_MS,
      redirectLimit: PRELAUNCH_FETCH_REDIRECT_LIMIT,
      captureTlsPeer: url.startsWith("https:"),
    });
    if (!response.ok) return response;
    return {
      ok: true as const,
      status: response.status,
      body: response.body,
      contentType: response.contentType,
      finalUrl: response.finalUrl,
      tlsValidTo: response.peerCertificate?.validTo ?? null,
    };
  };

  const discovered = await discoverScanTargets({
    startUrl: verdict.url.toString(),
    origin,
    fetchText,
    pause: async (ms) => {
      if (input.signal?.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    limit: input.pageLimit ?? PRELAUNCH_PAGE_LIMIT,
  });
  if (!discovered.ok) return { ok: false, message: discovered.message };

  const pagesFoundNotReached = [
    ...new Set([...discovered.skippedByRobots, ...discovered.overLimitUrls]),
  ].sort();

  const launchSnapshot = await runLaunchBasicsSiteChecks({
    origin,
    hostname: verdict.url.hostname,
    robotsText: discovered.robotsText,
    tlsValidTo: discovered.tlsValidTo,
    mode,
    resolver,
    signal: input.signal,
  });
  const siteLaunchProblems = launchSnapshot.siteProblems.map(launchProblemToScanKind);

  const policy: PolicyDocument = {
    version: 1,
    mode,
    allowedOrigins: [origin],
    allowedRisks: ["read_only"],
    maxRequests: 100,
    maxResponseBytes: 2_000_000,
  };

  const plannedPages = discovered.pages;
  const scannedPageUrls: string[] = [];
  const captures: PublicPageCapture[] = [];
  let partialTimeout = false;
  let captureFailed = false;

  const capturePage = async (pageUrl: string): Promise<boolean> => {
    try {
      const bundle = await input.capture({
        pages: [pageUrl],
        policy,
        signal: input.signal ?? new AbortController().signal,
        delayMs: discovered.delayMs,
      });
      captures.push(...bundle.captures);
      scannedPageUrls.push(pageUrl);
      return true;
    } catch {
      return false;
    }
  };

  for (let index = 0; index < plannedPages.length; index += 1) {
    if (input.signal?.aborted) {
      partialTimeout = true;
      break;
    }
    const ok = await capturePage(plannedPages[index]!);
    if (!ok) {
      if (input.signal?.aborted) {
        partialTimeout = true;
        break;
      }
      captureFailed = true;
      continue;
    }
    if (input.signal?.aborted) {
      partialTimeout = true;
      break;
    }
    if (index < plannedPages.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, discovered.delayMs));
    }
  }

  const pagesNotChecked = plannedPages.filter(
    (url) => !scannedPageUrls.some((done) => pageUrlKey(done) === pageUrlKey(url)),
  );

  if (scannedPageUrls.length === 0) {
    return {
      ok: false,
      message:
        partialTimeout || captureFailed
          ? "The check took too long before any page finished. Try again with a smaller site or fewer linked pages."
          : "The browser runner could not finish the check.",
    };
  }

  if (pagesNotChecked.length > 0) {
    partialTimeout = partialTimeout || captureFailed;
  }

  const buildReport = async (pagesScanned: string[]) => {
    let linkCheckResult: Awaited<ReturnType<typeof brokenLinksForCaptures>> | null = null;
    if (pagesScanned.length > 0) {
      try {
        linkCheckResult = await brokenLinksForCaptures({
          captures: desktopCaptures(captures),
          pages: pagesScanned,
          mode,
          origin,
          resolver,
          signal: input.signal,
          requireAllChecks: false,
          pause: async (ms) => {
            await new Promise((resolve) => setTimeout(resolve, ms || discovered.delayMs));
          },
        });
      } catch {
        if (!input.signal?.aborted) throw new Error("The link check could not finish.");
        linkCheckResult = null;
      }
    }
    const brokenLinks = linkCheckResult ?? [];
    const scanContext = {
      pagesScanned: pagesScanned.length,
      linkCheckAttempted: linkCheckResult !== null,
      mobileCapture: captures.some((capture) => capture.viewport.label === "mobile"),
      browserCapture: captures.length > 0,
      siteChecksAttempted: true,
      contactFormCheckAttempted: pagesScanned.length > 0,
    };

    const contactFormPages = prelaunchContactFormPagesFromCaptures({
      captures,
      pagesScanned,
    });

    const pageResults = problemsFromCaptures({
      pages: pagesScanned,
      captures,
      brokenLinks,
      secretFindings: [],
    });

    const scannedAt = new Date(input.now ?? Date.now()).toISOString();
    const report = buildFreePrelaunchReport({
      siteUrl: verdict.url.toString(),
      origin,
      scannedAt,
      scopeLine: scopeLine(pagesScanned.length),
      pages: pageResults,
      siteProblems: siteLaunchProblems,
      scanContext,
      pagesFoundNotReached,
      pagesNotChecked,
      pagesPlanned: plannedPages.length,
      partialTimeout,
      contactFormPages,
    });
    const snapshot: FreePrelaunchScanSnapshot = {
      pages: pageResults,
      siteProblems: siteLaunchProblems,
      contactFormPages,
      discoveredPageUrls: plannedPages,
    };
    return { report, snapshot };
  };

  if (plannedPages.length === 0) {
    const scannedAt = new Date(input.now ?? Date.now()).toISOString();
    const report = buildFreePrelaunchReport({
      siteUrl: verdict.url.toString(),
      origin,
      scannedAt,
      scopeLine: scopeLine(0),
      pages: [],
      siteProblems: siteLaunchProblems,
      scanContext: {
        pagesScanned: 0,
        linkCheckAttempted: false,
        mobileCapture: false,
        browserCapture: false,
        siteChecksAttempted: true,
        contactFormCheckAttempted: false,
      },
      pagesFoundNotReached,
      pagesNotChecked: [],
      partialTimeout: false,
      contactFormPages: [],
    });
    const snapshot: FreePrelaunchScanSnapshot = {
      pages: [],
      siteProblems: siteLaunchProblems,
      contactFormPages: [],
      discoveredPageUrls: plannedPages,
    };
    return {
      ok: true,
      report,
      screenshots: { desktop: null, mobile: null },
      snapshot,
    };
  }

  let built: Awaited<ReturnType<typeof buildReport>>;
  try {
    built = await buildReport(scannedPageUrls);
  } catch (error) {
    if (scannedPageUrls.length === 0) {
      const message =
        input.signal?.aborted
          ? "The check took too long before any page finished. Try again with a smaller site or fewer linked pages."
          : error instanceof Error
            ? error.message
            : "The check could not finish.";
      return { ok: false, message };
    }
    partialTimeout = true;
    try {
      built = await buildReport(scannedPageUrls);
    } catch {
      return {
        ok: false,
        message: "The check took too long and was stopped. Some pages were scanned but the report could not be saved.",
      };
    }
  }
  const screenshots = screenshotsForStartUrl({
    siteUrl: verdict.url.toString(),
    captures,
  });

  return { ok: true, report: built.report, screenshots, snapshot: built.snapshot };
}