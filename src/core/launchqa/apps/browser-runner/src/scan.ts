import { promises as fs } from "node:fs";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserServer,
  type Page,
  type Response,
  type Route,
} from "playwright";
import { policyDocumentSchema, type PolicyDocument } from "../../../packages/contracts/src/index";
import type {
  PublicPageCapture,
  PublicScanBox,
  PublicScanCaptureBundle,
} from "../../../packages/contracts/src/scan";
import { evaluateUrl } from "../../../packages/policy/src/network";
import { fetchPublic } from "../../../packages/policy/src/public-fetch";
import { defaultResolver } from "../../../packages/policy/src/verify";
import { summarizeContactFormSetupForCapture } from "../../../packages/qa/src/contact-form/prelaunch-setup";
import { headFactsFromHtml } from "../../../packages/qa/src/launch-basics";
import {
  PUBLIC_SCAN_PAGE_LOAD_FAILURE,
  PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE,
  publicScanDocumentOk,
  publicScanHasDocumentDom,
  publicScanPageLoadShouldReport,
} from "../../../packages/qa/src/public-scan-page-load";
import {
  publicScanDocumentResponseMatchesPage,
  publicScanPageUrlLooksCommitted,
  publicScanRedirectedAwayFromSite,
  publicScanResolveFinalUrl,
} from "../../../packages/qa/src/public-scan-navigation";
import { isDeniedNavigationUrl } from "./capture-deny";
import { withCaptureContextSlot } from "./capture-context-limit";
import { parseStorageState } from "./logged-in-scan";
import { publicScanPagesAtOnce } from "../../../packages/qa/src/runner-host-capacity";
import {
  CaptureDeadline,
  CONTEXT_CLOSE_CAP_MS,
  type CaptureTimingPhase,
  PUBLIC_SCAN_AXE_MIN_REMAINING_MS,
  PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS,
  PUBLIC_SCAN_VIEWPORT_MIN_START_MS,
  PUBLIC_SCAN_SETTLE_CAP_MS,
  pageHostFromUrl,
  pageSkippedNoTimeMessage,
  pageSkippedSlowMessage,
  publicScanPageTotalCapMs,
  publicScanViewportDeadlineMs,
  runPostCaptureBounded,
  shouldAbortScanRequest,
} from "./capture-timing";

function attachContactFormSetupAndStripHtml(captures: PublicPageCapture[]) {
  for (const capture of captures) {
    if (capture.viewport.label === "desktop" && capture.pageHtml?.trim()) {
      const summary = summarizeContactFormSetupForCapture({
        url: capture.url,
        finalUrl: capture.finalUrl,
        title: capture.title,
        documentStatus: capture.documentStatus,
        pageHtml: capture.pageHtml,
        responseHeaders: capture.responseHeaders,
      });
      if (summary) capture.contactFormSetup = summary;
    }
    delete capture.pageHtml;
  }
}

const POST_CAPTURE_PROXY_CLOSE_MS = 2_000;
const POST_CAPTURE_SECRET_MAPS_MS = 6_000;
const POST_CAPTURE_SECRET_SCAN_MS = 3_000;
const POST_CAPTURE_BROWSER_CLOSE_MS = 3_000;

import {
  isIgnorablePublicScanConsoleError,
  isIgnoredPublicScanTrackingUrl,
} from "../../../packages/qa/src/public-scan-tracking";
import { scanFindingNeedsScreenshot } from "../../../packages/qa/src/finding-screenshot-policy";
import { createScanRobotsAllows } from "../../../packages/qa/src/site-scan";
import { truncateSecurityHeaderValue } from "../../../packages/qa/src/security-header-limits";
import { blockedThirdPartyHost, shouldSkipScanRequest } from "../../../packages/qa/src/scan-third-party";
import { processTreeBytes } from "./chromium-memory";
import {
  CAPTURE_VIEWPORTS,
  FORM_FIELD_DIAGNOSTICS_SCRIPT,
  IMAGE_DIAGNOSTICS_SCRIPT,
  captureDelay,
  measurePage,
  scanCaptureContextOptions,
} from "./capture-common";
import { runSecretScan, secretHashKeyFromEnv } from "./run-secret-scan";
import { readScriptResponseBody, responseLooksLikeScript } from "./script-response-body";
import { SecretMaterialCollector, SECRET_SCAN_LIMITS } from "./secret-material-collector";
import { startPolicyProxy } from "./proxy";
import {
  captureAxeViolations,
  captureFormSecurity,
  captureWebVitals,
  corsWarningFromResponse,
} from "./capture-enrichment";
import { reviewPlatformPublicConfig } from "../../../packages/qa/src/check-engines/platform-config";
import {
  createRecordingTempDir,
  removePath,
  trimScanCaptureClip,
} from "./recording";
import {
  cropFindingElements,
  measureElementHighlightBoxes,
  emulatePhone,
  findingsFromViews,
  findingsToRecheck,
  settleWithin,
} from "./scan-page-views";
import { runPublicScanInteractionChecks } from "./public-scan-interaction-check";

const VIEWPORTS = CAPTURE_VIEWPORTS;

/** A single long attempt: a slow CPU needs more than 4s, and restarting a screenshot only loses the work. */
const SCREENSHOT_CAP_MS = 8_000;
const PAGE_SKIPPED_CRASH = "Skipped: the browser crashed while loading this page.";
/** Longest a single-load page may take including its recheck; the runner call is cut off at 54s. */
const SINGLE_LOAD_TOTAL_CAP_MS = 44_000;
const RECHECK_LOAD_CAP_MS = 14_000;
const RECHECK_MIN_START_MS = 5_000;
const MOBILE_VIEW_CAP_MS = 10_000;
const MOBILE_LOAD_CAP_MS = 14_000;
const CLIP_SIZE = { width: 720, height: 450 };
const CLIP_MAX_BASE64 = 700_000;
const pagesAtOnceDefault = () => publicScanPagesAtOnce();
/** The runner machine has 2 GB; above this, pages run one at a time. */
const PARALLEL_MEMORY_LIMIT_BYTES = 1_400 * 1_024 * 1_024;
const MEMORY_SAMPLE_MS = 750;

export type CaptureBrowser = { browser: Browser; server: BrowserServer };

const WARM_BROWSER_TTL_MS = 60_000;
let warm: { launch: Promise<CaptureBrowser>; expire: ReturnType<typeof setTimeout> } | null = null;

/** Starts a browser ahead of the next capture, so launch time overlaps the worker's page discovery. */
export function warmCaptureBrowser(): void {
  if (warm) return;
  const launch = launchCaptureBrowser();
  const expire = setTimeout(() => {
    warm = null;
    void launch.then((idle) => closeBrowserHard(idle.browser, idle.server, POST_CAPTURE_BROWSER_CLOSE_MS), () => undefined);
  }, WARM_BROWSER_TTL_MS);
  expire.unref?.();
  launch.catch(() => undefined);
  warm = { launch, expire };
}

async function takeCaptureBrowser(): Promise<CaptureBrowser> {
  const ready = warm;
  if (!ready) return launchCaptureBrowser();
  warm = null;
  clearTimeout(ready.expire);
  const browser = await ready.launch.catch(() => null);
  return browser?.browser.isConnected() ? browser : launchCaptureBrowser();
}

async function launchCaptureBrowser(): Promise<CaptureBrowser> {
  const launchArgs = ["--disable-dev-shm-usage", "--disable-gpu", "--proxy-bypass-list=<-loopback>"];
  let server: BrowserServer;
  try {
    server = await chromium.launchServer({ headless: true, args: launchArgs });
  } catch {
    server = await chromium.launchServer({ headless: true, args: [...launchArgs, "--no-sandbox"] });
  }
  return { server, browser: await chromium.connect(server.wsEndpoint()) };
}

export async function capturePublicPages(input: {
  pages: string[];
  policy: PolicyDocument;
  signal: AbortSignal;
  delayMs?: number;
  /** Confirmation pass: capture a short webm tail clip per viewport. */
  recordClip?: boolean;
  /** When set, only these viewport passes run (saves time on targeted re-checks). */
  viewports?: Array<"desktop" | "mobile">;
  storageState?: string;
  denyFragments?: string[];
  maxPages?: number;
  /**
   * Load each page once, check the phone view on that same page, and recheck critical and high findings
   * in the same browser context.
   */
  singleLoad?: boolean;
  /** Test hook: observe or replace browser launches. */
  launchBrowser?: () => Promise<CaptureBrowser>;
  /** Test hook: memory in use by the runner and its browsers. */
  memoryBytes?: () => number;
  memoryLimitBytes?: number;
}): Promise<PublicScanCaptureBundle> {
  const maxPages = input.maxPages ?? 15;
  if (input.pages.length === 0 || input.pages.length > maxPages) {
    throw new Error(`A public scan opens 1 to ${maxPages} pages.`);
  }
  for (const pageUrl of input.pages) {
    const verdict = evaluateUrl(pageUrl, { mode: input.policy.mode, allowedOrigins: input.policy.allowedOrigins });
    if (!verdict.ok) throw new Error(verdict.message);
  }
  const launch = input.launchBrowser ?? takeCaptureBrowser;
  let current = await launch().catch(() => launch());
  let relaunched = false;
  const ensureBrowser = async (): Promise<void> => {
    if (current.browser.isConnected() || relaunched) return;
    relaunched = true;
    console.error(JSON.stringify({ event: "public_scan_runner_browser_relaunch" }));
    await closeBrowserHard(current.browser, current.server, POST_CAPTURE_BROWSER_CLOSE_MS);
    current = await launch();
  };
  const captures: PublicPageCapture[] = [];
  const rechecks: PublicPageCapture[] = [];
  const pageHtmlByUrl = new Map<string, string>();
  const scanOrigin = new URL(input.pages[0] ?? "http://localhost").origin;
  let robotsText = "";
  try {
    const robotsResponse = await fetchPublic({
      url: `${scanOrigin}/robots.txt`,
      mode: input.policy.mode,
      allowedOrigins: input.policy.mode === "dev-fixture" ? input.policy.allowedOrigins : undefined,
      resolver: defaultResolver,
      sameOriginAs: scanOrigin,
      maxBytes: 250_000,
      timeoutMs: 6_000,
    });
    if (robotsResponse.ok) {
      robotsText = robotsResponse.body;
    }
  } catch {
    robotsText = "";
  }
  const robotsMatcher = createScanRobotsAllows({
    robotsText,
    ignoreDisallowRules: Boolean(input.storageState),
  });
  const collector = new SecretMaterialCollector({
    siteOrigin: scanOrigin,
    robotsAllows: robotsMatcher,
    fetchMap: async (url) => {
      const response = await fetchPublic({
        url,
        mode: input.policy.mode,
        allowedOrigins: input.policy.mode === "dev-fixture" ? input.policy.allowedOrigins : undefined,
        resolver: defaultResolver,
        sameOriginAs: scanOrigin,
        maxBytes: SECRET_SCAN_LIMITS.maxSourceMapBytes,
        timeoutMs: 8_000,
      });
      return response.ok ? { ok: true, body: response.body } : { ok: false, body: "" };
    },
  });
  const activeDeadlines = new Set<CaptureDeadline>();
  const useSingleLoad =
    input.singleLoad === true &&
    !input.recordClip &&
    (!input.viewports?.length || VIEWPORTS.every((viewport) => input.viewports!.includes(viewport.label)));
  /** Set once memory runs high or a page crashes; the caller then sends one page per call. */
  let degraded = false;
  const memoryBytes = input.memoryBytes ?? processTreeBytes;
  const memoryHigh = () => memoryBytes() > (input.memoryLimitBytes ?? PARALLEL_MEMORY_LIMIT_BYTES);

  /** Loads pages in one browser context, two at a time while memory allows. */
  const capturePagesSingleLoad = (): Promise<void> =>
    withCaptureContextSlot(async () => {
      const proxy = await startPolicyProxy({
        policy: { ...input.policy, maxRequests: input.policy.maxRequests * input.pages.length },
        allowPublicResources: input.policy.mode !== "dev-fixture",
      });
      let shared: { context: BrowserContext; blocked: Set<string>; browser: Browser } | null = null;
      const openContext = async () => {
        await ensureBrowser();
        if (shared?.browser === current.browser) return shared;
        const storageState = parseStorageState(input.storageState);
        const context = await current.browser.newContext({
          ...scanCaptureContextOptions({ viewport: VIEWPORTS[0]!, proxyPort: proxy.port }),
          ...(storageState ? { storageState } : {}),
        });
        const blocked = new Set<string>();
        await installReadOnlyGuards(
          context,
          { pageUrl: input.pages[0]!, policy: input.policy, denyFragments: input.denyFragments },
          blocked,
        );
        shared = { context, blocked, browser: current.browser };
        return shared;
      };
      const loadPage = async (pageUrl: string): Promise<SingleLoadOutcome> => {
        try {
          const open = await openContext();
          return await captureSingleLoad({
            browser: open.browser,
            sharedContext: open,
            pageUrl,
            policy: input.policy,
            proxyPort: proxy.port,
            collector,
            requestSignal: input.signal,
            storageState: input.storageState,
            denyFragments: input.denyFragments,
            activeDeadlines,
          });
        } catch (error) {
          return {
            captures: VIEWPORTS.map((viewport) =>
              captureViewportFailureCapture(pageUrl, viewport, error, "This page could not be checked."),
            ),
            rechecks: [],
            crashed: !current.browser.isConnected(),
          };
        }
      };
      const sampler = setInterval(() => {
        if (memoryHigh()) degraded = true;
      }, MEMORY_SAMPLE_MS);
      try {
        const queue = [...input.pages];
        while (queue.length > 0 && !input.signal.aborted) {
          if (memoryHigh()) degraded = true;
          const batch = queue.splice(0, degraded ? 1 : pagesAtOnceDefault());
          await openContext();
          const outcomes = await Promise.all(batch.map(loadPage));
          for (const [index, first] of outcomes.entries()) {
            let outcome = first;
            if (outcome.crashed && !input.signal.aborted) {
              degraded = true;
              await ensureBrowser();
              if (current.browser.isConnected()) outcome = await loadPage(batch[index]!);
              if (outcome.crashed) for (const capture of outcome.captures) capture.skippedReason = PAGE_SKIPPED_CRASH;
            }
            for (const capture of outcome.captures) {
              captures.push(capture);
              if (capture.viewport.label === "desktop" && capture.pageHtml) {
                pageHtmlByUrl.set(batch[index]!, capture.pageHtml);
              }
            }
            rechecks.push(...outcome.rechecks);
          }
          if (queue.length > 0 && input.delayMs) await captureDelay(input.delayMs, input.signal).catch(() => undefined);
        }
      } finally {
        clearInterval(sampler);
        const open = shared as { context: BrowserContext } | null;
        if (open) await settleWithin(open.context.close(), CONTEXT_CLOSE_CAP_MS);
        await runPostCaptureBounded("proxy_close", POST_CAPTURE_PROXY_CLOSE_MS, () => proxy.close(), {
          pageHost: pageHostFromUrl(input.pages[0]!),
        });
      }
    }, input.signal);

  const onRequestAbort = () => {
    for (const deadline of activeDeadlines) {
      void deadline.forceExpire("goto");
    }
  };
  input.signal.addEventListener("abort", onRequestAbort);
  try {
    if (useSingleLoad) {
      await capturePagesSingleLoad();
    }
    let first = true;
    for (const pageUrl of useSingleLoad ? [] : input.pages) {
      if (input.signal.aborted) break;
      if (!first && input.delayMs && input.delayMs > 0) {
        try {
          await captureDelay(input.delayMs, input.signal);
        } catch {
          break;
        }
      }
      first = false;
      let proxy: Awaited<ReturnType<typeof startPolicyProxy>>;
      try {
        proxy = await startPolicyProxy({
          policy: input.policy,
          allowPublicResources: input.policy.mode !== "dev-fixture",
        });
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "public_scan_runner_page_proxy_error",
            pageHost: pageHostFromUrl(pageUrl),
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        for (const viewport of VIEWPORTS) {
          captures.push(
            captureViewportFailureCapture(pageUrl, viewport, error, "This page could not be checked."),
          );
        }
        continue;
      }
      try {
        const pageHost = pageHostFromUrl(pageUrl);
        const activeViewports = VIEWPORTS.filter(
          (viewport) =>
            !input.viewports?.length || input.viewports.includes(viewport.label),
        );
        const viewportCaptures: PublicPageCapture[] = [];
        const pageTotalCapMs = publicScanPageTotalCapMs();
        const pageDeadlineAt = Date.now() + pageTotalCapMs;
        const viewportDeadlineMs = publicScanViewportDeadlineMs();
        for (const [index, viewport] of activeViewports.entries()) {
          if (input.signal.aborted) break;
          if (index > 0 && pageDeadlineAt - Date.now() < PUBLIC_SCAN_VIEWPORT_MIN_START_MS) {
            const skipped = captureViewportFailureCapture(pageUrl, viewport, "page_time_used", pageSkippedNoTimeMessage());
            skipped.skippedReason = pageSkippedNoTimeMessage();
            viewportCaptures.push(skipped);
            continue;
          }
          const attempt = async (): Promise<{ capture: PublicPageCapture; crashed: boolean }> => {
            let deadline: CaptureDeadline | null = null;
            let pageCrashed = false;
            try {
              const capture = await captureOne({
                browser: current.browser,
                pageUrl,
                viewport,
                policy: input.policy,
                proxyPort: proxy.port,
                collector,
                createDeadline: () => {
                  const now = Date.now();
                  const budget = Math.min(viewportDeadlineMs, pageDeadlineAt - now);
                  deadline = new CaptureDeadline(
                    now + budget,
                    pageHost,
                    pageUrl,
                    viewport.label,
                    input.signal,
                    budget,
                  );
                  activeDeadlines.add(deadline);
                  return deadline;
                },
                onPageCrash: () => {
                  pageCrashed = true;
                },
                requestSignal: input.signal,
                recordClip: input.recordClip === true,
                storageState: input.storageState,
                denyFragments: input.denyFragments,
              });
              return { capture, crashed: pageCrashed || !current.browser.isConnected() };
            } catch (error) {
              console.error(
                JSON.stringify({
                  event: "public_scan_runner_viewport_capture_error",
                  pageHost,
                  viewport: viewport.label,
                  message: error instanceof Error ? error.message : String(error),
                }),
              );
              return {
                capture: captureViewportFailureCapture(pageUrl, viewport, error),
                crashed: pageCrashed || !current.browser.isConnected(),
              };
            } finally {
              if (deadline) activeDeadlines.delete(deadline);
            }
          };
          await ensureBrowser();
          let outcome = await attempt();
          if (outcome.crashed && !input.signal.aborted) {
            await ensureBrowser();
            if (current.browser.isConnected() && pageDeadlineAt - Date.now() > PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS) {
              outcome = await attempt();
            }
            if (outcome.crashed) outcome.capture.skippedReason = PAGE_SKIPPED_CRASH;
          }
          viewportCaptures.push(outcome.capture);
        }
        for (const capture of viewportCaptures) {
          captures.push(capture);
          if (capture.viewport.label === "desktop" && capture.pageHtml) {
            pageHtmlByUrl.set(pageUrl, capture.pageHtml);
          }
        }
        if (input.signal.aborted) break;
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "public_scan_runner_page_capture_error",
            pageHost: pageHostFromUrl(pageUrl),
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        for (const viewport of VIEWPORTS) {
          captures.push(
            captureViewportFailureCapture(pageUrl, viewport, error, "This page could not be checked."),
          );
        }
      } finally {
        await runPostCaptureBounded("proxy_close", POST_CAPTURE_PROXY_CLOSE_MS, () => proxy.close(), {
          pageHost: pageHostFromUrl(pageUrl),
        });
      }
    }
  } finally {
    input.signal.removeEventListener("abort", onRequestAbort);
    await closeBrowserHard(current.browser, current.server, POST_CAPTURE_BROWSER_CLOSE_MS);
  }
  if (input.signal.aborted) {
    attachContactFormSetupAndStripHtml(captures);
    return { captures, secretFindings: [], secretScan: { skippedAssets: collector.skipped } };
  }
  const skipSecretScan = process.env.LAUNCHQA_PRELAUNCH_PACKAGE === "1";
  let secret: { findings: []; meta: { skippedAssets: typeof collector.skipped } } = {
    findings: [],
    meta: { skippedAssets: collector.skipped },
  };
  if (!skipSecretScan) {
    const sourceMapSegments =
      (await runPostCaptureBounded("secret_maps", POST_CAPTURE_SECRET_MAPS_MS, () =>
        collector.finalizeSourceMaps(),
      )) ?? [];
    secret =
      (await runPostCaptureBounded("secret_scan", POST_CAPTURE_SECRET_SCAN_MS, async () =>
        runSecretScan({
          pages: [...pageHtmlByUrl.entries()].map(([url, html]) => ({ url, html })),
          scripts: collector.scripts,
          sourceMapSegments,
          skipped: collector.skipped,
          hashKey: secretHashKeyFromEnv(process.env.APP_ENCRYPTION_KEY),
        }),
      )) ?? { findings: [], meta: { skippedAssets: collector.skipped } };
  }
  attachContactFormSetupAndStripHtml([...captures, ...rechecks]);
  return {
    captures,
    ...(input.singleLoad ? { rechecks, pagesAtOnce: degraded ? 1 : pagesAtOnceDefault() } : {}),
    secretFindings: secret.findings,
    secretScan: secret.meta,
  };
}

function captureLayoutFallback(viewportWidth: number) {
  return {
    documentScrollWidth: viewportWidth,
    documentClientWidth: viewportWidth,
    viewportInnerWidth: viewportWidth,
  };
}

function captureViewportFailureCapture(
  pageUrl: string,
  viewport: (typeof CAPTURE_VIEWPORTS)[number],
  error: unknown,
  message = "The browser could not finish capturing this page.",
): PublicPageCapture {
  return assemblePageCapture({
    pageUrl,
    finalUrl: pageUrl,
    viewport,
    title: "",
    screenshotBase64: null,
    documentStatus: null,
    boxes: [],
    consoleErrors: [error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)],
    failedRequests: [{ url: pageUrl, status: null, error: message }],
    links: [],
    layout: captureLayoutFallback(viewport.width),
    documentHeadersEvaluated: viewport.label !== "desktop",
  });
}

function assemblePageCapture(input: {
  pageUrl: string;
  finalUrl: string;
  viewport: (typeof CAPTURE_VIEWPORTS)[number];
  title: string;
  screenshotBase64: string | null;
  documentStatus: number | null;
  slowFullLoad?: boolean;
  boxes: PublicScanBox[];
  consoleErrors: string[];
  failedRequests: PublicPageCapture["failedRequests"];
  links: Array<{ href: string; text: string }>;
  layout: PublicPageCapture["layout"];
  pageHtml?: string | null;
  head?: PublicPageCapture["head"];
  responseHeaders?: PublicPageCapture["responseHeaders"];
  mixedContentUrls?: PublicPageCapture["mixedContentUrls"];
  imagesMissingAlt?: PublicPageCapture["imagesMissingAlt"];
  documentHeadersEvaluated?: PublicPageCapture["documentHeadersEvaluated"];
  axeViolations?: PublicPageCapture["axeViolations"];
  webVitals?: PublicPageCapture["webVitals"];
  corsWarnings?: PublicPageCapture["corsWarnings"];
  formSecurity?: PublicPageCapture["formSecurity"];
  platformReviews?: PublicPageCapture["platformReviews"];
  clipWebmBase64?: string | null;
  blockedHosts?: string[];
  interactionChecks?: PublicPageCapture["interactionChecks"];
  imageDiagnostics?: PublicPageCapture["imageDiagnostics"];
  formFields?: PublicPageCapture["formFields"];
}): PublicPageCapture {
  return {
    url: input.pageUrl,
    finalUrl: input.finalUrl,
    title: input.title,
    viewport: input.viewport,
    screenshotBase64: input.screenshotBase64,
    clipWebmBase64: input.clipWebmBase64 ?? null,
    head: input.head,
    documentStatus: input.documentStatus,
    slowFullLoad: input.slowFullLoad,
    boxes: input.boxes,
    consoleErrors: input.consoleErrors,
    failedRequests: input.failedRequests,
    links: input.links,
    layout: input.layout,
    pageHtml: input.pageHtml,
    responseHeaders: input.responseHeaders,
    mixedContentUrls: input.mixedContentUrls,
    imagesMissingAlt: input.imagesMissingAlt,
    documentHeadersEvaluated: input.documentHeadersEvaluated,
    axeViolations: input.axeViolations,
    webVitals: input.webVitals,
    corsWarnings: input.corsWarnings,
    formSecurity: input.formSecurity,
    platformReviews: input.platformReviews,
    blockedHosts: input.blockedHosts,
    interactionChecks: input.interactionChecks,
    imageDiagnostics: input.imageDiagnostics,
    formFields: input.formFields,
  };
}

async function closeBrowserHard(
  browser: Browser,
  browserServer: BrowserServer,
  capMs: number,
): Promise<void> {
  const started = Date.now();
  const result = await Promise.race([
    (async () => {
      await browser.close().catch(() => undefined);
      await browserServer.close().catch(() => undefined);
      return "closed" as const;
    })(),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), Math.max(50, capMs))),
  ]);
  if (result === "closed") {
    console.error(
      JSON.stringify({
        event: "public_scan_runner_capture_phase",
        phase: "browser_close",
        durationMs: Date.now() - started,
        capMs,
      }),
    );
    return;
  }
  await browserServer.kill().catch(() => undefined);
  console.error(
    JSON.stringify({
      event: "public_scan_runner_capture_phase",
      phase: "browser_close_forced",
      durationMs: Date.now() - started,
      capMs,
    }),
  );
}

async function readLivePageSignals(
  page: Page,
  deadline: CaptureDeadline,
): Promise<{ title: string; bodyTextLength: number } | null> {
  return deadline.runBounded("content", () =>
    page
      .evaluate(() => ({
        title: document.title || "",
        bodyTextLength: (document.body?.innerText || "").trim().length,
      }))
      .catch(() => null),
  );
}

async function captureViewportViaCdp(page: Page, timeoutMs: number): Promise<Buffer | null> {
  const cap = Math.max(50, timeoutMs);
  const deadlineAt = Date.now() + cap;
  const remainingMs = () => Math.max(0, deadlineAt - Date.now());
  const session = await Promise.race([
    page.context().newCDPSession(page),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), remainingMs())),
  ]);
  if (!session) return null;
  try {
    const result = await Promise.race([
      session.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 45,
        fromSurface: true,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remainingMs())),
    ]);
    if (!result || typeof result !== "object" || !("data" in result)) return null;
    const data = (result as { data?: string }).data;
    return typeof data === "string" && data.length > 0 ? Buffer.from(data, "base64") : null;
  } catch {
    return null;
  } finally {
    void Promise.race([
      session.detach().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remainingMs()))),
    ]);
  }
}

async function takeViewportScreenshot(
  page: Page,
  deadline: CaptureDeadline,
  primaryPhase: CaptureTimingPhase,
): Promise<string | null> {
  if (deadline.expired()) return null;
  const attempts: Array<{ phase: CaptureTimingPhase; timeout: number; run: () => Promise<Buffer | null> }> = [
    {
      phase: primaryPhase,
      timeout: SCREENSHOT_CAP_MS,
      run: () =>
        page
          .screenshot({
            type: "jpeg",
            quality: 45,
            fullPage: false,
            animations: "disabled",
            caret: "hide",
            timeout: Math.min(SCREENSHOT_CAP_MS, deadline.remainingMs() || 300),
          })
          .catch(() => null),
    },
    {
      phase: "screenshot_cdp",
      timeout: 2_000,
      run: () => captureViewportViaCdp(page, Math.min(2_000, deadline.remainingMs() || 300)),
    },
  ];
  for (const attempt of attempts) {
    const budget = Math.min(attempt.timeout, deadline.remainingMs() || 300);
    if (budget <= 0) return null;
    const buffer = await deadline.track(attempt.phase, () =>
      Promise.race([
        attempt.run(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), budget)),
      ]),
    );
    if (buffer) return buffer.toString("base64");
  }
  return null;
}

async function closeContextSafely(
  context: BrowserContext | null,
  deadline: CaptureDeadline,
): Promise<void> {
  if (!context) return;
  const cap = Math.min(CONTEXT_CLOSE_CAP_MS, Math.max(1_000, deadline.remainingMs()));
  await deadline.track("close", async () => {
    await Promise.race([
      context.close(),
      new Promise<void>((resolve) => setTimeout(resolve, cap)),
    ]).catch(() => undefined);
  });
}

async function continueRoute(route: Route): Promise<void> {
  try {
    await route.continue();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("Route is already handled")) throw error;
  }
}

async function abortRoute(route: Route, reason: "blockedbyclient" = "blockedbyclient"): Promise<void> {
  try {
    await route.abort(reason);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("Route is already handled")) throw error;
  }
}

async function installReadOnlyGuards(
  context: BrowserContext,
  input: { pageUrl: string; policy: PolicyDocument; denyFragments?: string[] },
  blocked: Set<string>,
): Promise<void> {
  await context.addInitScript(() => {
    document.addEventListener(
      "submit",
      (event) => {
        console.info("LaunchQA: blocked form submit (read-only scan)");
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    const style = document.createElement("style");
    style.textContent =
      "*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0s!important;transition-duration:0.001ms!important;scroll-behavior:auto!important}";
    if (document.documentElement) document.documentElement.appendChild(style);
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = request.url();
    const resourceType = request.resourceType();
    const frame = request.isNavigationRequest() ? request.frame() : null;
    const skipped = shouldSkipScanRequest({
      url,
      pageUrl: input.pageUrl,
      resourceType,
      mainNavigation: frame != null && frame.parentFrame() === null,
    });
    if (skipped || shouldAbortScanRequest(url, resourceType)) {
      blocked.add(url);
      await abortRoute(route);
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      blocked.add(url);
      if (process.env.LAUNCHQA_LOG_READ_ONLY === "1") {
        process.stderr.write(`LaunchQA: blocked ${method} ${url} (read-only scan)\n`);
      }
      await abortRoute(route);
      return;
    }
    if (isDeniedNavigationUrl(url, input.denyFragments ?? [])) {
      blocked.add(url);
      await abortRoute(route);
      return;
    }
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) {
      await continueRoute(route);
      return;
    }
    const verdict = evaluateUrl(url, {
      mode: input.policy.mode,
      allowedOrigins: input.policy.mode === "dev-fixture" ? input.policy.allowedOrigins : undefined,
    });
    if (!verdict.ok) {
      blocked.add(url);
      await abortRoute(route);
      return;
    }
    await continueRoute(route);
  });
}

type CaptureOneInput = {
  browser: Browser;
  pageUrl: string;
  viewport: (typeof CAPTURE_VIEWPORTS)[number];
  policy: PolicyDocument;
  proxyPort: number;
  collector: SecretMaterialCollector;
  requestSignal: AbortSignal;
  recordClip?: boolean;
  storageState?: string;
  denyFragments?: string[];
  onPageCrash: () => void;
  /** Open the page in this context and leave the context open. */
  sharedContext?: { context: BrowserContext; blocked: Set<string> };
  /** Runs on the loaded page, after its snapshot and before it closes. */
  afterSnapshot?: (page: Page, snapshot: PublicPageCapture) => Promise<void>;
  /** Record this page load to a webm file. */
  clipPath?: string;
};

/** The deadline starts once a context slot is free, so time spent queued does not count against the page. */
async function captureOne(
  input: CaptureOneInput & { createDeadline: () => CaptureDeadline },
): Promise<PublicPageCapture> {
  return withCaptureContextSlot(async () => {
    if (input.policy.mode === "dev-fixture" && input.pageUrl.includes("/__capture_throw__/")) {
      throw new Error("dev_fixture_capture_throw");
    }
    return captureOneImpl({ ...input, deadline: input.createDeadline() });
  }, input.requestSignal);
}

async function captureOneImpl(input: CaptureOneInput & { deadline: CaptureDeadline }): Promise<PublicPageCapture> {
  const blocked = input.sharedContext?.blocked ?? new Set<string>();
  const consoleErrors: string[] = [];
  const failedRequests: PublicPageCapture["failedRequests"] = [];
  const mixedContentUrls = new Set<string>();
  const blockedHosts = new Set<string>();
  const pageIsHttps = input.pageUrl.startsWith("https:");
  let context: BrowserContext | null = null;
  let documentStatus: number | null = null;
  let documentResponseUrl: string | null = null;
  let finalUrl = input.pageUrl;
  let xRobotsTag: string | null = null;
  let responseHeaders: Record<string, string> | null = null;
  let domContentLoaded = false;
  let slowFullLoad = false;
  let measured = {
    title: "",
    boxes: [] as PublicScanBox[],
    links: [] as Array<{ href: string; text: string }>,
    layout: captureLayoutFallback(input.viewport.width),
  };
  let screenshotBase64: string | null = null;
  let pageHtml: string | null = null;
  let head: PublicPageCapture["head"] = null;
  let imagesMissingAlt: PublicPageCapture["imagesMissingAlt"] = undefined;
  let imageDiagnostics: PublicPageCapture["imageDiagnostics"];
  let formFields: PublicPageCapture["formFields"];
  const corsWarnings: NonNullable<PublicPageCapture["corsWarnings"]> = [];
  let axeViolations: PublicPageCapture["axeViolations"];
  let webVitals: PublicPageCapture["webVitals"];
  let formSecurity: PublicPageCapture["formSecurity"];
  let platformReviews: PublicPageCapture["platformReviews"];
  let navigationFailed = false;
  let navigationCommitted = false;
  let hardNavigationError = false;
  let navigationTimedOut = false;
  let documentHeadersEvaluated = input.viewport.label !== "desktop";
  let page: Page | null = null;
  let onNavigateAbort: (() => void) | null = null;
  let clipWebmBase64: string | null = null;
  let interactionChecks: PublicPageCapture["interactionChecks"];
  let videoDir: string | null = null;
  if (input.recordClip) {
    try {
      videoDir = await createRecordingTempDir("launchqa-scan-");
    } catch {
      videoDir = null;
    }
  }

  const returnPartial = () =>
    assemblePageCapture({
      pageUrl: input.pageUrl,
      finalUrl: finalUrl || input.pageUrl,
      viewport: input.viewport,
      title: measured.title,
      screenshotBase64,
      documentStatus,
      slowFullLoad: slowFullLoad || undefined,
      boxes: measured.boxes,
      consoleErrors,
      failedRequests,
      links: measured.links,
      layout: measured.layout
        ? {
            ...measured.layout,
            viewportInnerWidth: input.viewport.width,
            documentClientWidth: input.viewport.width,
          }
        : captureLayoutFallback(input.viewport.width),
      pageHtml: pageHtml ?? undefined,
      head: head ?? undefined,
      responseHeaders: responseHeaders ?? undefined,
      mixedContentUrls: mixedContentUrls.size > 0 ? [...mixedContentUrls].slice(0, 15) : undefined,
      imagesMissingAlt,
      documentHeadersEvaluated,
      axeViolations,
      webVitals,
      corsWarnings: corsWarnings.length > 0 ? corsWarnings : undefined,
      formSecurity,
      platformReviews,
      clipWebmBase64,
      blockedHosts: blockedHosts.size > 0 ? [...blockedHosts].slice(0, 40) : undefined,
      interactionChecks,
      imageDiagnostics,
      formFields,
    });

  try {
  const playwrightStorage = parseStorageState(input.storageState);
  context = input.sharedContext?.context ?? await input.deadline.runBounded("context", () =>
    input.browser.newContext({
      ...scanCaptureContextOptions({
        viewport: input.viewport,
        proxyPort: input.proxyPort,
      }),
      ...(playwrightStorage ? { storageState: playwrightStorage } : {}),
      ...(videoDir
        ? {
            recordVideo: {
              dir: videoDir,
              size: { width: input.viewport.width, height: input.viewport.height },
            },
          }
        : {}),
    }),
  );
  if (!context) return returnPartial();
  input.deadline.bindTeardown(async () => {
    if (input.sharedContext) {
      await page?.close().catch(() => undefined);
      return;
    }
    const ctx = context;
    context = null;
    page = null;
    if (!ctx) return;
    await Promise.race([
      ctx.close(),
      new Promise<void>((resolve) => setTimeout(resolve, CONTEXT_CLOSE_CAP_MS)),
    ]).catch(() => undefined);
  });

  page = await input.deadline.runBounded("route", async () => {
    if (!input.sharedContext) await installReadOnlyGuards(context!, input, blocked);
    return await context!.newPage();
  });
  if (!page) {
    const capture = returnPartial();
    if (input.deadline.expired()) capture.skippedReason = pageSkippedSlowMessage();
    return capture;
  }
  const capturePage = page;
  capturePage.on("crash", () => {
    input.onPageCrash();
    if (input.sharedContext) void capturePage.close().catch(() => undefined);
    else void context?.close().catch(() => undefined);
  });
  onNavigateAbort = () => {
    void capturePage.close({ runBeforeUnload: false }).catch(() => undefined);
  };
  if (input.clipPath) {
    await settleWithin(capturePage.screencast.start({ path: input.clipPath, size: CLIP_SIZE }), 2_000);
  }
  if (input.requestSignal.aborted) onNavigateAbort();
  else input.requestSignal.addEventListener("abort", onNavigateAbort, { once: true });

  const noteDocumentResponse = (response: Response) => {
    const request = response.request();
    if (request.resourceType() !== "document" || response.frame() !== capturePage.mainFrame()) return;
    const responseUrl = response.url();
    const liveUrl = capturePage.url();
    const trackAsNavigationDocument =
      publicScanDocumentResponseMatchesPage(responseUrl, input.pageUrl) ||
      publicScanDocumentResponseMatchesPage(responseUrl, finalUrl) ||
      publicScanPageUrlLooksCommitted(responseUrl);
    if (!trackAsNavigationDocument) return;
    documentStatus = response.status();
    documentResponseUrl = responseUrl;
    navigationCommitted = publicScanPageUrlLooksCommitted(liveUrl || responseUrl);
    finalUrl = publicScanResolveFinalUrl(input.pageUrl, documentResponseUrl, liveUrl);
    const evaluateHeaders =
      input.viewport.label === "desktop" &&
      (publicScanDocumentResponseMatchesPage(responseUrl, input.pageUrl) ||
        publicScanDocumentResponseMatchesPage(responseUrl, finalUrl));
    if (evaluateHeaders) {
      const headers = response.headers();
      responseHeaders = Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name.toLowerCase(), truncateSecurityHeaderValue(String(value))]),
      );
      documentHeadersEvaluated = true;
      const header = headers["x-robots-tag"];
      if (typeof header === "string" && header.trim()) {
        xRobotsTag = header.trim().slice(0, 240);
      }
    }
  };

  capturePage.on("download", (download) => void download.cancel());
  capturePage.on("popup", (popup) => void popup.close());
  capturePage.on("request", (request) => {
    const host = blockedThirdPartyHost(request.url(), input.pageUrl);
    if (host) blockedHosts.add(host);
  });
  capturePage.on("console", (message) => {
    const text = message.text();
    if (process.env.LAUNCHQA_LOG_READ_ONLY === "1" && text.includes("LaunchQA: blocked form submit")) {
      process.stderr.write(`${text}\n`);
    }
    if (message.type() !== "error") return;
    if (consoleErrors.length >= 10) return;
    const snippet = text.slice(0, 300);
    if (isIgnorablePublicScanConsoleError(snippet)) return;
    // An error about something the scan itself did not load is not the site's fault.
    if (blockedThirdPartyHost(message.location().url, input.pageUrl)) return;
    if ([...blockedHosts].some((host) => snippet.includes(host))) return;
    consoleErrors.push(snippet);
  });
  capturePage.on("pageerror", (error) => {
    if (consoleErrors.length >= 10) return;
    const text = error.message.slice(0, 300);
    if (isIgnorablePublicScanConsoleError(text)) return;
    consoleErrors.push(text);
  });
  const pendingScriptReads: Promise<void>[] = [];
  capturePage.on("response", (response) => {
    noteDocumentResponse(response);
    if (pageIsHttps) {
      const reqUrl = response.url();
      if (reqUrl.startsWith("http://")) {
        mixedContentUrls.add(reqUrl.slice(0, 400));
      }
    }
    const corsHint = corsWarningFromResponse(response, input.pageUrl);
    if (corsHint && corsWarnings.length < 8) corsWarnings.push(corsHint);
    pendingScriptReads.push(
      (async () => {
        if (response.request().method() !== "GET") return;
        if (response.status() >= 400) return;
        if (!responseLooksLikeScript(response)) return;
        const buffer = await readScriptResponseBody(response);
        if (!buffer) return;
        await input.collector.noteScriptResponse({
          url: response.url(),
          contentType: response.headers()["content-type"],
          body: buffer,
          pageUrl: input.pageUrl,
        });
      })(),
    );
    if (response.status() < 400 || failedRequests.length >= 20) return;
    if (blocked.has(response.url())) return;
    const responseUrl = response.url();
    if (isIgnoredPublicScanTrackingUrl(responseUrl)) return;
    failedRequests.push({ url: responseUrl, status: response.status(), error: null });
  });
  capturePage.on("requestfailed", (request) => {
    if (request.isNavigationRequest()) {
      const navigationError = request.failure()?.errorText ?? "";
      if (
        /ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_RESET|ERR_UNSAFE_PORT/i.test(
          navigationError,
        )
      ) {
        hardNavigationError = true;
        navigationFailed = true;
      }
      return;
    }
    if (request.method() !== "GET" && request.method() !== "HEAD") return;
    if (blocked.has(request.url()) || failedRequests.length >= 20) return;
    const requestUrl = request.url();
    if (isIgnoredPublicScanTrackingUrl(requestUrl)) return;
    const error = request.failure()?.errorText ?? "";
    if (/ERR_ABORTED|BLOCKED_BY_CLIENT|blockedbyclient/i.test(error)) return;
    if (failedRequests.some((item) => item.url === requestUrl)) return;
    failedRequests.push({ url: requestUrl, status: null, error: "The request failed." });
  });

  if (!hardNavigationError && !input.deadline.expired()) {
    const gotoTimeout = Math.max(1_000, input.deadline.remainingMs() - PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS);
    try {
      const response = await input.deadline.runBounded("goto", () =>
        capturePage.goto(input.pageUrl, { waitUntil: "domcontentloaded", timeout: gotoTimeout }),
      );
      if (response) noteDocumentResponse(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      navigationTimedOut = /timeout/i.test(message);
      if (
        /ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_RESET|ERR_UNSAFE_PORT|NS_ERROR_CONNECTION_REFUSED/i.test(
          message,
        )
      ) {
        hardNavigationError = true;
        navigationFailed = true;
      } else if (hardNavigationError || !navigationCommitted) {
        navigationFailed = true;
      }
    }
    if (publicScanPageUrlLooksCommitted(capturePage.url() || documentResponseUrl || finalUrl)) {
      navigationCommitted = true;
      navigationFailed = false;
    } else if (hardNavigationError) {
      navigationFailed = true;
    }
    finalUrl = publicScanResolveFinalUrl(input.pageUrl, documentResponseUrl, capturePage.url());
  }
  const captureStoppedEarly = input.deadline.expired() || input.requestSignal.aborted;
  if (navigationCommitted && !captureStoppedEarly) {
    const readyState = await input.deadline.runBounded("domcontentloaded", () =>
      capturePage
        .waitForLoadState("domcontentloaded", { timeout: 1_000 })
        .then(() => publicScanPageUrlLooksCommitted(capturePage.url()))
        .catch(() => false),
    );
    domContentLoaded = readyState === true;
    if (domContentLoaded) finalUrl = capturePage.url() || finalUrl;
    else slowFullLoad = true;
  }
  if (!navigationCommitted) {
    navigationFailed = true;
  }
  if (domContentLoaded && !captureStoppedEarly) {
    const navigationStatus = await input.deadline.runBounded("content", () =>
      capturePage
        .evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.responseStatus)
        .catch(() => undefined),
    );
    if (documentStatus == null && typeof navigationStatus === "number" && navigationStatus > 0) {
      documentStatus = navigationStatus;
    }
    const settleMs = Math.min(
      PUBLIC_SCAN_SETTLE_CAP_MS,
      input.deadline.remainingMs() - PUBLIC_SCAN_POST_NAVIGATION_RESERVE_MS,
    );
    if (settleMs > 0 && !input.deadline.expired()) {
      await input.deadline.runBounded("settle", () =>
        capturePage.waitForLoadState("load", { timeout: settleMs }).catch(() => {
          slowFullLoad = true;
        }),
      );
    } else {
      slowFullLoad = true;
    }
  }
  documentStatus = await resolveDocumentStatus(capturePage, documentStatus, input.deadline);
  finalUrl = publicScanResolveFinalUrl(input.pageUrl, documentResponseUrl, capturePage.url());
  if (input.viewport.label === "desktop" && domContentLoaded && documentHeadersEvaluated && !xRobotsTag) {
    const headerSnapshot = await input.deadline.runBounded("content", () =>
      capturePage
        .evaluate(() => document.querySelector("meta[http-equiv='x-robots-tag']")?.getAttribute("content") ?? null)
        .catch(() => null),
    );
    if (typeof headerSnapshot === "string" && headerSnapshot.trim()) {
      xRobotsTag = headerSnapshot.trim().slice(0, 240);
    }
  }

  if (publicScanRedirectedAwayFromSite(input.pageUrl, finalUrl)) {
    failedRequests.push({
      url: input.pageUrl,
      status: null,
      error: "This page redirected away from the site, so it was not checked.",
    });
    return assemblePageCapture({
      pageUrl: input.pageUrl,
      finalUrl: input.pageUrl,
      viewport: input.viewport,
      title: "",
      screenshotBase64: null,
      documentStatus,
      boxes: [],
      consoleErrors,
      failedRequests,
      links: [],
      layout: captureLayoutFallback(input.viewport.width),
      documentHeadersEvaluated,
    });
  }

  const screenshotPhase: CaptureTimingPhase =
    input.viewport.label === "desktop" ? "screenshot_desktop" : "screenshot_mobile";
  // With no response at all, a screenshot would only show the blank tab.
  const noDocument = navigationTimedOut && !navigationCommitted && documentStatus == null;
  if (!noDocument && !captureStoppedEarly && !input.deadline.expired()) {
    screenshotBase64 = await takeViewportScreenshot(capturePage, input.deadline, screenshotPhase);
  }
  if (domContentLoaded && !captureStoppedEarly && !input.deadline.expired()) {
    const remaining = input.deadline.remainingMs();
    const axeBudget = remaining >= PUBLIC_SCAN_AXE_MIN_REMAINING_MS ? Math.min(2_500, remaining) : 0;
    const [vitalsResult, axeResult] = await Promise.all([
      input.deadline.runBounded("content", () => captureWebVitals(capturePage)),
      axeBudget > 0
        ? input.deadline.runBounded("content", () => captureAxeViolations(capturePage, axeBudget))
        : Promise.resolve(null),
    ]);
    webVitals = vitalsResult ?? undefined;
    axeViolations = axeResult ?? undefined;
  }
  const measuredResult = !input.deadline.expired()
    ? await input.deadline.runBounded("measure", () =>
    measure(capturePage).catch(() => ({
      title: "",
      boxes: [] as PublicScanBox[],
      links: [] as Array<{ href: string; text: string }>,
      layout: captureLayoutFallback(input.viewport.width),
    })),
      )
    : null;
  if (measuredResult) measured = measuredResult;
  if (input.viewport.label === "desktop" && !input.deadline.expired()) {
    pageHtml = await input.deadline.runBounded("content", () => capturePage.content().catch(() => null));
    if (pageHtml) {
      head = headFactsFromHtml(pageHtml, documentHeadersEvaluated ? xRobotsTag : null);
      input.collector.noteInlineScriptsFromHtml(pageHtml, input.pageUrl);
      platformReviews = reviewPlatformPublicConfig(pageHtml, input.pageUrl).map((item) => ({
        ruleId: item.ruleId,
        severity: item.severity,
        summary: item.summary,
        evidence: item.evidence,
        fingerprintTarget: item.fingerprintTarget,
      }));
      formSecurity =
        (await input.deadline.runBounded("content", () => captureFormSecurity(capturePage))) ?? undefined;
    } else if (xRobotsTag && documentHeadersEvaluated) {
      head = headFactsFromHtml("", xRobotsTag);
    }
    const diagnostics = await input.deadline.runBounded("content", () =>
      capturePage
        .evaluate(
          `(async () => ({ images: await (${IMAGE_DIAGNOSTICS_SCRIPT}), forms: (${FORM_FIELD_DIAGNOSTICS_SCRIPT}) }))()`,
        )
        .catch(() => ({ images: [], forms: [] })),
    );
    if (diagnostics && typeof diagnostics === "object" && "images" in diagnostics && "forms" in diagnostics) {
      imageDiagnostics = diagnostics.images as PublicPageCapture["imageDiagnostics"];
      formFields = diagnostics.forms as PublicPageCapture["formFields"];
    }
    imagesMissingAlt =
      (await input.deadline.runBounded("content", () =>
        capturePage
          .evaluate(() => {
            const out: Array<{ src: string }> = [];
            const images = document.querySelectorAll("img");
            for (let i = 0; i < images.length && out.length < 8; i += 1) {
              const img = images[i]!;
              const w = img.naturalWidth || img.width || 0;
              const h = img.naturalHeight || img.height || 0;
              if (w > 0 && h > 0 && w < 4 && h < 4) continue;
              const alt = img.getAttribute("alt");
              if (alt === "") {
                const role = (img.getAttribute("role") || "").toLowerCase();
                if (role === "presentation" || img.getAttribute("aria-hidden") === "true") continue;
                continue;
              }
              if (alt != null && alt.trim() !== "") continue;
              const src = (img.currentSrc || img.src || "").slice(0, 200);
              out.push({ src });
            }
            return out;
          })
          .catch(() => []),
      )) ?? [];
  }
  if (!input.deadline.expired()) {
    await input.deadline.runBounded("script_reads", async () => {
      if (pendingScriptReads.length === 0) return;
      const cap = Math.min(2_000, input.deadline.remainingMs());
      if (cap <= 0) return;
      await Promise.race([
        Promise.all(pendingScriptReads),
        new Promise<void>((resolve) => setTimeout(resolve, cap)),
      ]);
    });
  }
  if (
    input.viewport.label === "desktop" &&
    domContentLoaded &&
    !input.deadline.expired() &&
    !input.requestSignal.aborted
  ) {
    const checks = await input.deadline.runBounded("content", () =>
      runPublicScanInteractionChecks({
        page: capturePage,
        pageUrl: input.pageUrl,
        pageTitle: measured.title.trim() || input.pageUrl,
        deadline: input.deadline,
        dedupeKeys: new Set(),
      }),
    );
    if (checks && checks.length > 0) interactionChecks = checks;
  }
  if (input.afterSnapshot && domContentLoaded && !input.requestSignal.aborted) {
    await input.afterSnapshot(capturePage, returnPartial());
  }
  if (input.clipPath) await settleWithin(capturePage.screencast.stop(), 3_000);
  const pageHtmlLength = pageHtml?.length ?? 0;
  const liveSignals =
    (!input.deadline.expired()
      ? await readLivePageSignals(capturePage, input.deadline)
      : null) ?? { title: measured.title, bodyTextLength: 0 };
  const contentTitle =
    measured.title.trim().length > 0 ? measured.title : liveSignals.title;
  const bodyTextLength = liveSignals.bodyTextLength;
  const shownBeforeTimeUp =
    input.deadline.expired() &&
    !hardNavigationError &&
    publicScanDocumentOk(documentStatus) &&
    (screenshotBase64?.length ?? 0) > 100;
  if (
    !shownBeforeTimeUp &&
    publicScanPageLoadShouldReport({
      documentStatus,
      hardNavigationError,
      navigationFailed:
        hardNavigationError ||
        !navigationCommitted ||
        (navigationFailed && !domContentLoaded && documentStatus == null),
      title: contentTitle,
      pageUrl: input.pageUrl,
      pageHtmlLength,
      bodyTextLength,
      hasMeaningfulScreenshot: !!(screenshotBase64 && screenshotBase64.length > 100),
    })
  ) {
    failedRequests.push({
      url: input.pageUrl,
      status: documentStatus,
      error: PUBLIC_SCAN_PAGE_LOAD_FAILURE,
    });
  } else if (
    !(screenshotBase64 && screenshotBase64.length > 100) &&
    publicScanHasDocumentDom({
      title: contentTitle,
      pageUrl: input.pageUrl,
      pageHtmlLength,
      bodyTextLength,
    })
  ) {
    failedRequests.push({
      url: input.pageUrl,
      status: null,
      error: PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE,
    });
  } else {
    for (let i = failedRequests.length - 1; i >= 0; i -= 1) {
      const failed = failedRequests[i]!;
      if (failed.error === PUBLIC_SCAN_PAGE_LOAD_FAILURE) {
        failedRequests.splice(i, 1);
        continue;
      }
      if (failed.error !== "The request failed.") continue;
      try {
        const normalized = new URL(failed.url, input.pageUrl).href.replace(/\/$/, "");
        const pageNorm = new URL(finalUrl || input.pageUrl).href.replace(/\/$/, "");
        if (normalized === pageNorm) failedRequests.splice(i, 1);
      } catch {
        // keep
      }
    }
  }
  if (input.recordClip && capturePage && context) {
    const video = capturePage.video();
    await capturePage.waitForTimeout(400).catch(() => undefined);
    await closeContextSafely(context, input.deadline);
    context = null;
    page = null;
    const rawClipPath = videoDir ? `${videoDir}/capture-raw.webm` : null;
    if (video && rawClipPath) {
      const clip = await input.deadline.runBounded("content", async () => {
        await video.saveAs(rawClipPath).catch(() => undefined);
        return trimScanCaptureClip(rawClipPath);
      });
      if (clip) clipWebmBase64 = clip.toString("base64");
      await removePath(rawClipPath);
    }
    if (videoDir) await removePath(videoDir).catch(() => undefined);
  }
  const result = returnPartial();
  const loaded =
    (screenshotBase64?.length ?? 0) > 100 ||
    publicScanHasDocumentDom({ title: contentTitle, pageUrl: input.pageUrl, pageHtmlLength, bodyTextLength });
  if (noDocument || (!loaded && !hardNavigationError && (navigationTimedOut || input.deadline.expired()))) {
    result.skippedReason = pageSkippedSlowMessage();
  }
  return result;
  } finally {
    if (onNavigateAbort) input.requestSignal.removeEventListener("abort", onNavigateAbort);
    if (input.sharedContext) await settleWithin(Promise.resolve(page?.close()), CONTEXT_CLOSE_CAP_MS);
    else await closeContextSafely(context, input.deadline);
    if (videoDir && !clipWebmBase64) await removePath(videoDir).catch(() => undefined);
  }
}

/** The phone view of a page that is already loaded at desktop size. */
async function phoneView(
  page: Page,
  desktop: PublicPageCapture,
  budgetMs: number,
): Promise<PublicPageCapture | null> {
  const endsAt = Date.now() + budgetMs;
  const viewport = VIEWPORTS[1]!;
  const session = await settleWithin(emulatePhone(page, viewport), endsAt - Date.now());
  if (!session) return null;
  const measured = await settleWithin(measure(page), endsAt - Date.now());
  if (!measured) return null;
  const axeBudget = Math.min(2_500, endsAt - Date.now());
  const axeViolations = (axeBudget >= 500 ? await captureAxeViolations(page, axeBudget) : null) ?? undefined;
  const capture = assemblePageCapture({
    pageUrl: desktop.url,
    finalUrl: desktop.finalUrl,
    viewport,
    title: measured.title,
    screenshotBase64: null,
    documentStatus: desktop.documentStatus,
    boxes: measured.boxes,
    consoleErrors: [],
    failedRequests: [],
    links: measured.links,
    layout: { ...measured.layout, viewportInnerWidth: viewport.width, documentClientWidth: viewport.width },
    documentHeadersEvaluated: true,
    axeViolations,
  });
  const findings = () =>
    findingsFromViews(desktop.url, [desktop, capture]).filter((problem) => /iPhone/.test(problem.viewport ?? ""));
  capture.crops = await cropFindingElements(page, findings(), endsAt - Date.now());
  const cropped = new Set(capture.crops.map((crop) => crop.element));
  // A finding with no element to crop still needs to show the phone view it was seen on.
  if (
    findings().some(
      (problem) =>
        scanFindingNeedsScreenshot(problem) &&
        (!problem.element || !cropped.has(problem.element)),
    )
  ) {
    const shot = await settleWithin(captureViewportViaCdp(page, 2_000), 2_000);
    capture.screenshotBase64 = shot?.toString("base64") ?? null;
  }
  if (!capture.screenshotBase64) {
    const budget = Math.max(500, endsAt - Date.now());
    const shot = await settleWithin(
      page
        .screenshot({
          type: "jpeg",
          quality: 45,
          fullPage: false,
          animations: "disabled",
          caret: "hide",
          timeout: Math.min(2_000, budget),
        })
        .catch(() => null),
      budget,
    );
    capture.screenshotBase64 =
      shot?.toString("base64") ??
      (await settleWithin(captureViewportViaCdp(page, Math.min(2_000, budget)), budget))?.toString("base64") ??
      null;
  }
  return capture;
}

type SingleLoadOutcome = { captures: PublicPageCapture[]; rechecks: PublicPageCapture[]; crashed: boolean };

async function captureSingleLoad(
  input: Omit<CaptureOneInput, "viewport" | "onPageCrash" | "sharedContext"> & {
    activeDeadlines: Set<CaptureDeadline>;
    sharedContext: { context: BrowserContext; blocked: Set<string> };
  },
): Promise<SingleLoadOutcome> {
    const [desktopViewport, mobileViewport] = [VIEWPORTS[0]!, VIEWPORTS[1]!];
    const startedAt = Date.now();
    const pageHost = pageHostFromUrl(input.pageUrl);
    const pageTotalCapMs = publicScanPageTotalCapMs();
    const viewportDeadlineMs = publicScanViewportDeadlineMs();
    const pageEndsAt = startedAt + pageTotalCapMs;
    let crashed = false;
    const timing = { desktopMs: 0, phoneMs: 0, recheckMs: 0 };
    const deadlines: CaptureDeadline[] = [];
    const createDeadline = (endsAt: number) => {
      const configuredMs = Math.max(0, endsAt - Date.now());
      const deadline = new CaptureDeadline(
        endsAt,
        pageHost,
        input.pageUrl,
        "desktop",
        input.requestSignal,
        configuredMs,
      );
      deadlines.push(deadline);
      input.activeDeadlines.add(deadline);
      return deadline;
    };
    const rechecks: PublicPageCapture[] = [];
    try {
      const shared = {
        ...input,
        viewport: desktopViewport,
        onPageCrash: () => {
          crashed = true;
        },
      };

      const loaded = (capture: PublicPageCapture) =>
        !capture.skippedReason && !capture.failedRequests.some((item) => item.error === PUBLIC_SCAN_PAGE_LOAD_FAILURE);
      let adapts = false;
      // A second load reads the same inline scripts again, which would report each secret in them twice.
      const unused = new SecretMaterialCollector({ siteOrigin: new URL(input.pageUrl).origin });
      const loadPage = async (load: { endsAt: number; clipPath?: string; phone: boolean; again?: boolean }) => {
        let crops: PublicPageCapture["crops"];
        let emulated: PublicPageCapture | null = null;
        const capture = await captureOneImpl({
          ...shared,
          ...(load.again ? { collector: unused } : {}),
          deadline: createDeadline(load.endsAt),
          clipPath: load.clipPath,
          afterSnapshot: async (page, snapshot) => {
            const pageFindings = findingsFromViews(input.pageUrl, [snapshot]);
            const measured = await measureElementHighlightBoxes(
              page,
              pageFindings,
              pageEndsAt - Date.now(),
            );
            if (measured.length > 0) {
              snapshot.elementHighlightBoxes = [...(snapshot.elementHighlightBoxes ?? []), ...measured];
            }
            crops = await cropFindingElements(page, pageFindings, pageEndsAt - Date.now());
            // A site that serves different pages by user agent cannot be shown on a phone by resizing this one.
            adapts = /user-agent/i.test(snapshot.responseHeaders?.vary ?? "");
            const budget = Math.min(MOBILE_VIEW_CAP_MS, Math.max(load.endsAt, pageEndsAt) - Date.now());
            if (load.phone && !adapts && budget > 1_000) {
              const phoneStartedAt = Date.now();
              emulated = await phoneView(page, snapshot, budget);
              if (!load.again) timing.phoneMs = Date.now() - phoneStartedAt;
            }
          },
        });
        capture.crops = crops;
        return { capture, emulated: emulated as PublicPageCapture | null };
      };
      /** A real phone load, only for sites that serve phones a different page. */
      const loadAsPhone = async (load: { endsAt: number; clipPath?: string }) => {
        let crops: PublicPageCapture["crops"];
        const capture = await captureOneImpl({
          ...shared,
          sharedContext: undefined,
          viewport: mobileViewport,
          deadline: createDeadline(load.endsAt),
          clipPath: load.clipPath,
          afterSnapshot: async (page, snapshot) => {
            const pageFindings = findingsFromViews(input.pageUrl, [snapshot]);
            const measured = await measureElementHighlightBoxes(
              page,
              pageFindings,
              load.endsAt - Date.now(),
            );
            if (measured.length > 0) {
              snapshot.elementHighlightBoxes = [...(snapshot.elementHighlightBoxes ?? []), ...measured];
            }
            crops = await cropFindingElements(page, pageFindings, load.endsAt - Date.now());
          },
        });
        capture.crops = crops;
        return capture;
      };

      const first = await loadPage({ endsAt: startedAt + viewportDeadlineMs, phone: true });
      const desktop = first.capture;
      let phone = first.emulated;
      timing.desktopMs = Date.now() - startedAt - timing.phoneMs;
      if (!phone && adapts && loaded(desktop) && pageEndsAt - Date.now() > RECHECK_MIN_START_MS) {
        const phoneStartedAt = Date.now();
        phone = await loadAsPhone({ endsAt: Math.min(pageEndsAt, Date.now() + MOBILE_LOAD_CAP_MS) });
        timing.phoneMs = Date.now() - phoneStartedAt;
      }
      if (!phone) {
        phone = captureViewportFailureCapture(input.pageUrl, mobileViewport, "phone_view_unavailable");
        phone.consoleErrors = [];
        phone.failedRequests = [];
        phone.skippedReason = desktop.skippedReason ?? pageSkippedNoTimeMessage();
      }

      const severe = loaded(desktop)
        ? findingsToRecheck(input.pageUrl, [desktop, ...(phone.skippedReason ? [] : [phone])])
        : [];
      const recheckStartedAt = Date.now();
      const phoneOnly = (problem: { viewport: string | null }) =>
        /iPhone/.test(problem.viewport ?? "") && !/Desktop/i.test(problem.viewport ?? "");
      const budget = Math.min(RECHECK_LOAD_CAP_MS, startedAt + SINGLE_LOAD_TOTAL_CAP_MS - Date.now());
      if (severe.length > 0 && budget >= RECHECK_MIN_START_MS && !crashed && !input.requestSignal.aborted) {
        const endsAt = Date.now() + budget;
        const clipDir = await createRecordingTempDir("launchqa-recheck-").catch(() => null);
        const clipPath = clipDir ? `${clipDir}/recheck.webm` : undefined;
        const realPhone = adapts && severe.some(phoneOnly);
        const reloadDesktop = !realPhone || !severe.every(phoneOnly);
        const keep = async (views: PublicPageCapture[], clipped: boolean) => {
          const [main] = views;
          if (!main || !loaded(main)) return;
          if (clipped && clipPath) {
            const clip = await fs.readFile(clipPath).then((bytes) => bytes.toString("base64"), () => null);
            if (clip && clip.length <= CLIP_MAX_BASE64) main.clipWebmBase64 = clip;
          }
          rechecks.push(...views);
        };
        try {
          if (reloadDesktop) {
            const again = await loadPage({ endsAt, clipPath, phone: severe.some(phoneOnly), again: true });
            await keep([again.capture, ...(again.emulated ? [again.emulated] : [])], true);
          }
          if (realPhone && endsAt - Date.now() > 1_000) {
            const clipped = !reloadDesktop;
            await keep([await loadAsPhone({ endsAt, clipPath: clipped ? clipPath : undefined })], clipped);
          }
        } finally {
          if (clipDir) await fs.rm(clipDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
      timing.recheckMs = Date.now() - recheckStartedAt;
      console.error(
        JSON.stringify({
          event: "public_scan_page_view_timing",
          path: new URL(input.pageUrl).pathname,
          ...timing,
          totalMs: Date.now() - startedAt,
          blockedHosts: desktop.blockedHosts?.length ?? 0,
        }),
      );
      return { captures: [desktop, phone], rechecks, crashed: crashed || !input.browser.isConnected() };
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "public_scan_runner_viewport_capture_error",
          pageHost,
          viewport: "desktop",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return {
        captures: VIEWPORTS.map((viewport) => captureViewportFailureCapture(input.pageUrl, viewport, error)),
        rechecks: [],
        crashed: crashed || !input.browser.isConnected(),
      };
    } finally {
      for (const deadline of deadlines) input.activeDeadlines.delete(deadline);
    }
}

async function resolveDocumentStatus(
  page: Page,
  initial: number | null,
  deadline: CaptureDeadline,
): Promise<number | null> {
  if (initial != null) return initial;
  if (deadline.expired()) return null;
  const status = await deadline.runBounded("content", () =>
    page
      .waitForResponse(
        (candidate) =>
          candidate.request().resourceType() === "document" &&
          candidate.frame() === page.mainFrame(),
        { timeout: Math.min(2_000, deadline.remainingMs() || 200) },
      )
      .then((response) => response.status())
      .catch(() => null),
  );
  return status ?? null;
}

async function measure(page: Page): ReturnType<typeof measurePage> {
  return measurePage(page);
}

export function parseScanBody(
  body: unknown,
):
  | {
      ok: true;
      pages: string[];
      policy: PolicyDocument;
      delayMs: number;
      recordClip: boolean;
      viewports: Array<"desktop" | "mobile"> | null;
      storageState?: string;
      denyFragments?: string[];
      maxPages?: number;
      singleLoad: boolean;
    }
  | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "Invalid body." };
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.pages) || record.pages.some((page) => typeof page !== "string")) {
    return { ok: false, message: "pages must be a list of URLs." };
  }
  const policy = policyDocumentSchema.safeParse(record.policy);
  if (!policy.success) return { ok: false, message: "Policy document is invalid." };
  const delayMs = typeof record.delayMs === "number" && record.delayMs >= 0 && record.delayMs <= 10_000 ? record.delayMs : 750;
  const recordClip = record.recordClip === true;
  let viewports: Array<"desktop" | "mobile"> | null = null;
  if (Array.isArray(record.viewports)) {
    const picked = record.viewports.filter(
      (item): item is "desktop" | "mobile" => item === "desktop" || item === "mobile",
    );
    if (picked.length > 0) viewports = [...new Set(picked)];
  }
  const storageState = typeof record.storageState === "string" ? record.storageState : undefined;
  const denyFragments = Array.isArray(record.denyFragments)
    ? record.denyFragments.filter((item): item is string => typeof item === "string")
    : undefined;
  const maxPagesRaw = record.maxPages;
  const maxPages =
    typeof maxPagesRaw === "number" && maxPagesRaw >= 1 && maxPagesRaw <= 100 ? maxPagesRaw : undefined;
  return {
    ok: true,
    pages: record.pages,
    policy: policy.data,
    delayMs,
    recordClip,
    viewports,
    storageState,
    denyFragments,
    maxPages,
    singleLoad: record.singleLoad === true,
  };
}
