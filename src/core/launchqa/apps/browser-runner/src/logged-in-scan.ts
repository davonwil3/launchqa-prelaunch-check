import { chromium, type Browser, type BrowserContextOptions, type Response } from "playwright";
import { policyDocumentSchema, type PolicyDocument } from "../../../packages/contracts/src/index";
import type {
  CaptureEnvironmentKind,
  CaptureFormLabels,
  LoggedInPageCapture,
  SecretScanEnvelope,
} from "../../../packages/contracts/src/scan";
import { evaluateUrl } from "../../../packages/policy/src/network";
import { fetchPublic } from "../../../packages/policy/src/public-fetch";
import { defaultResolver } from "../../../packages/policy/src/verify";
import { OriginRateLimiter, isReadOnlyHttpMethod, originFromUrl } from "../../../packages/qa/src/origin-rate-limit";
import { createScanRobotsAllows } from "../../../packages/qa/src/site-scan";
import {
  CAPTURE_VIEWPORTS,
  FORM_LABELS_SCRIPT,
  SCRIPT_SRCS_SCRIPT,
  captureDelay,
  measurePage,
  scanCaptureContextOptions,
} from "./capture-common";
import { isDeniedNavigationUrl } from "./capture-deny";
import {
  collectMixedContentUrl,
  flagsFromPlaywrightCookies,
  headerMapFrom,
  mergeCookieFlags,
  parseSetCookieFlags,
  securityObservationsFrom,
} from "./capture-security";
import { runSecretScan, secretHashKeyFromEnv } from "./run-secret-scan";
import { readScriptResponseBody, responseLooksLikeScript } from "./script-response-body";
import { SecretMaterialCollector, SECRET_SCAN_LIMITS } from "./secret-material-collector";
import { startPolicyProxy } from "./proxy";
import { CaptureDeadline } from "./capture-timing";
import { runPublicScanInteractionChecks } from "./public-scan-interaction-check";

export function parseStorageState(storageState: string | undefined): BrowserContextOptions["storageState"] | undefined {
  if (!storageState) return undefined;
  try {
    const parsed = JSON.parse(storageState) as { cookies?: unknown; origins?: unknown };
    if (Array.isArray(parsed.cookies) && Array.isArray(parsed.origins)) {
      return parsed as BrowserContextOptions["storageState"];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function redirectChainFrom(response: Response | null): LoggedInPageCapture["redirectChain"] {
  if (!response) return [];
  const chain: LoggedInPageCapture["redirectChain"] = [];
  let request = response.request();
  const hops: Array<{ url: string; status: number | null }> = [];
  hops.unshift({ url: request.url(), status: response.status() });
  while (request.redirectedFrom()) {
    request = request.redirectedFrom()!;
    hops.unshift({ url: request.url(), status: null });
  }
  for (const hop of hops.slice(0, 12)) {
    chain.push(hop);
  }
  return chain;
}

function emptyDeniedCapture(input: {
  pageUrl: string;
  viewport: (typeof CAPTURE_VIEWPORTS)[number];
  environmentKind: CaptureEnvironmentKind;
}): LoggedInPageCapture {
  return {
    url: input.pageUrl,
    finalUrl: input.pageUrl,
    title: "",
    viewport: input.viewport,
    screenshotBase64: null,
    documentStatus: null,
    boxes: [],
    consoleErrors: [],
    failedRequests: [],
    links: [],
    environmentKind: input.environmentKind,
    responseHeaders: {},
    setCookies: [],
    forms: [],
    scriptSrcs: [],
    redirectChain: [],
    securityObservations: [],
    denied: true,
  };
}

export async function captureLoggedInPages(input: {
  pages: string[];
  policy: PolicyDocument;
  environmentKind: CaptureEnvironmentKind;
  storageState?: string;
  userDenyFragments?: string[];
  signal: AbortSignal;
  delayMs?: number;
}): Promise<{ captures: LoggedInPageCapture[] } & SecretScanEnvelope> {
  if (input.pages.length === 0 || input.pages.length > 10) {
    throw new Error("A logged-in scan opens 1 to 10 pages.");
  }
  const denyFragments = input.userDenyFragments ?? [];
  const policy = effectivePolicyForCapture(input.policy, input.environmentKind);
  for (const pageUrl of input.pages) {
    const verdict = evaluateUrl(pageUrl, { mode: policy.mode, allowedOrigins: policy.allowedOrigins });
    if (!verdict.ok) throw new Error(verdict.message);
    if (isDeniedNavigationUrl(pageUrl, denyFragments)) {
      throw new Error("A requested page matches the navigation deny list.");
    }
  }
  const limiter = new OriginRateLimiter({ kind: input.environmentKind });
  const launchArgs = ["--disable-dev-shm-usage", "--proxy-bypass-list=<-loopback>"];
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true, args: launchArgs });
  } catch {
    browser = await chromium.launch({ headless: true, args: [...launchArgs, "--no-sandbox"] });
  }
  const parsedState = parseStorageState(input.storageState);
  const captures: LoggedInPageCapture[] = [];
  const pageHtmlByUrl = new Map<string, string>();
  const scanOrigin = new URL(input.pages[0] ?? "http://localhost").origin;
  let robotsText = "";
  try {
    const robotsResponse = await fetchPublic({
      url: `${scanOrigin}/robots.txt`,
      mode: policy.mode,
      allowedOrigins: policy.mode === "dev-fixture" ? policy.allowedOrigins : undefined,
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
      const origin = originFromUrl(url);
      if (origin) await limiter.waitForOrigin(origin);
      const response = await fetchPublic({
        url,
        mode: policy.mode,
        allowedOrigins: policy.mode === "dev-fixture" ? policy.allowedOrigins : undefined,
        resolver: defaultResolver,
        sameOriginAs: scanOrigin,
        maxBytes: SECRET_SCAN_LIMITS.maxSourceMapBytes,
        timeoutMs: 8_000,
      });
      return response.ok ? { ok: true, body: response.body } : { ok: false, body: "" };
    },
  });
  try {
    let firstPage = true;
    for (const pageUrl of input.pages) {
      if (input.signal.aborted) throw new Error("cancelled");
      const origin = originFromUrl(pageUrl);
      if (origin) await limiter.waitForOrigin(origin);
      if (!firstPage && input.delayMs && input.delayMs > 0) {
        await captureDelay(input.delayMs, input.signal);
      }
      firstPage = false;
      const proxy = await startPolicyProxy({
        policy,
        allowPublicResources: policy.mode !== "dev-fixture",
      });
      try {
        for (let v = 0; v < CAPTURE_VIEWPORTS.length; v += 1) {
          const viewport = CAPTURE_VIEWPORTS[v]!;
          if (input.signal.aborted) throw new Error("cancelled");
          if (v > 0) {
            const gapOrigin = originFromUrl(pageUrl);
            if (gapOrigin) await limiter.waitForOrigin(gapOrigin);
            if (input.delayMs && input.delayMs > 0) await captureDelay(input.delayMs, input.signal);
          }
          const capture = await captureLoggedInOne({
            browser,
            pageUrl,
            viewport,
            policy,
            proxyPort: proxy.port,
            environmentKind: input.environmentKind,
            storageState: parsedState,
            denyFragments,
            limiter,
            collector,
          });
          captures.push(capture);
          if (viewport.label === "desktop" && capture.pageHtml) {
            pageHtmlByUrl.set(pageUrl, capture.pageHtml);
          }
        }
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await browser.close();
  }
  const sourceMapSegments = await collector.finalizeSourceMaps();
  const secret = runSecretScan({
    pages: [...pageHtmlByUrl.entries()].map(([url, html]) => ({ url, html })),
    scripts: collector.scripts,
    sourceMapSegments,
    skipped: collector.skipped,
    hashKey: secretHashKeyFromEnv(process.env.APP_ENCRYPTION_KEY),
  });
  for (const capture of captures) {
    delete capture.pageHtml;
    if (capture.denied) continue;
    capture.secretFindings = secret.findings;
    capture.secretScan = secret.meta;
  }
  return {
    captures,
    secretFindings: secret.findings,
    secretScan: secret.meta,
  };
}

async function captureLoggedInOne(input: {
  browser: Browser;
  pageUrl: string;
  viewport: (typeof CAPTURE_VIEWPORTS)[number];
  policy: PolicyDocument;
  proxyPort: number;
  environmentKind: CaptureEnvironmentKind;
  storageState: BrowserContextOptions["storageState"];
  denyFragments: string[];
  limiter: OriginRateLimiter;
  collector: SecretMaterialCollector;
}): Promise<LoggedInPageCapture> {
  if (isDeniedNavigationUrl(input.pageUrl, input.denyFragments)) {
    return emptyDeniedCapture({
      pageUrl: input.pageUrl,
      viewport: input.viewport,
      environmentKind: input.environmentKind,
    });
  }

  const blocked = new Set<string>();
  const consoleErrors: string[] = [];
  const failedRequests: LoggedInPageCapture["failedRequests"] = [];
  const setCookieRaw: string[] = [];
  const mixedContentUrls = new Set<string>();
  let documentHeaders: Array<{ name: string; value: string }> = [];
  const pageIsHttps = input.pageUrl.startsWith("https:");

  const context = await input.browser.newContext(
    scanCaptureContextOptions({
      viewport: input.viewport,
      proxyPort: input.proxyPort,
      storageState: input.storageState,
    }),
  );

  await context.addInitScript(() => {
    document.addEventListener(
      "submit",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  });

  await context.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = request.url();
    if (!isReadOnlyHttpMethod(method)) {
      blocked.add(url);
      await route.abort("blockedbyclient");
      return;
    }
    if (isDeniedNavigationUrl(url, input.denyFragments)) {
      blocked.add(url);
      await route.abort("blockedbyclient");
      return;
    }
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) {
      await route.continue();
      return;
    }
    const verdict = evaluateUrl(url, {
      mode: input.policy.mode,
      allowedOrigins: input.policy.mode === "dev-fixture" ? input.policy.allowedOrigins : undefined,
    });
    if (!verdict.ok) {
      blocked.add(url);
      await route.abort("blockedbyclient");
      return;
    }
    const mixed = collectMixedContentUrl(input.pageUrl, url);
    if (mixed) mixedContentUrls.add(mixed);
    await route.continue();
  });

  const page = await context.newPage();
  page.on("download", (download) => void download.cancel());
  page.on("popup", (popup) => void popup.close());
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (consoleErrors.length >= 10) return;
    consoleErrors.push(message.text().slice(0, 300));
  });
  page.on("pageerror", (error) => {
    if (consoleErrors.length >= 10) return;
    consoleErrors.push(error.message.slice(0, 300));
  });
  const pendingScriptReads: Promise<void>[] = [];
  page.on("response", (response) => {
    const headers = response.headers();
    const cookies = headers["set-cookie"];
    if (cookies) {
      for (const item of cookies.split(/\n(?=[^;]+=)/).filter(Boolean)) {
        if (setCookieRaw.length < 25) setCookieRaw.push(item.slice(0, 800));
      }
    }
    const origin = originFromUrl(input.pageUrl);
    if (origin && (response.status() === 429 || response.status() === 503)) {
      input.limiter.noteThrottle(origin, response.status());
    }
    pendingScriptReads.push(
      (async () => {
        if (!isReadOnlyHttpMethod(response.request().method())) return;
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
    if (response.status() >= 400 && failedRequests.length < 20) {
      if (!blocked.has(response.url())) {
        failedRequests.push({ url: response.url(), status: response.status(), error: null });
      }
    }
  });
  page.on("requestfailed", (request) => {
    if (!isReadOnlyHttpMethod(request.method())) return;
    if (blocked.has(request.url()) || failedRequests.length >= 20) return;
    const error = request.failure()?.errorText ?? "";
    if (/ERR_ABORTED|BLOCKED_BY_CLIENT|blockedbyclient/i.test(error)) return;
    if (failedRequests.some((item) => item.url === request.url())) return;
    failedRequests.push({ url: request.url(), status: null, error: "The request failed." });
  });

  let documentStatus: number | null = null;
  let finalUrl = input.pageUrl;
  let navigationResponse: Response | null = null;
  try {
    navigationResponse = await page.goto(input.pageUrl, { waitUntil: "domcontentloaded", timeout: 12_000 });
    documentStatus = navigationResponse?.status() ?? null;
    documentHeaders = navigationResponse ? Object.entries(navigationResponse.headers()).map(([name, value]) => ({ name, value })) : [];
    const navigationSetCookie = navigationResponse?.headers()["set-cookie"];
    if (navigationSetCookie && setCookieRaw.length < 25) {
      setCookieRaw.push(navigationSetCookie.slice(0, 800));
    }
    finalUrl = page.url() || input.pageUrl;
    await page.waitForLoadState("networkidle", { timeout: 2_000 }).catch(() => undefined);
  } catch {
    failedRequests.push({ url: input.pageUrl, status: documentStatus, error: "The page did not load." });
  }

  if (isDeniedNavigationUrl(finalUrl, input.denyFragments)) {
    await context.close();
    return emptyDeniedCapture({
      pageUrl: input.pageUrl,
      viewport: input.viewport,
      environmentKind: input.environmentKind,
    });
  }

  const origin = new URL(input.pageUrl).origin;
  let stayed = false;
  try {
    stayed = new URL(finalUrl).origin === origin;
  } catch {
    stayed = false;
  }
  if (!stayed) {
    failedRequests.push({
      url: input.pageUrl,
      status: null,
      error: "This page redirected away from the site, so it was not checked.",
    });
    await context.close();
    return {
      url: input.pageUrl,
      finalUrl: input.pageUrl,
      title: "",
      viewport: input.viewport,
      screenshotBase64: null,
      documentStatus,
      boxes: [],
      consoleErrors,
      failedRequests,
      links: [],
      environmentKind: input.environmentKind,
      responseHeaders: headerMapFrom(documentHeaders),
      setCookies: parseSetCookieFlags(setCookieRaw),
      forms: [],
      scriptSrcs: [],
      redirectChain: redirectChainFrom(navigationResponse),
      securityObservations: [],
    };
  }

  const measured = await measurePage(page).catch(() => ({
    title: "",
    boxes: [] as LoggedInPageCapture["boxes"],
    links: [] as Array<{ href: string; text: string }>,
  }));
  const forms = (await page.evaluate(FORM_LABELS_SCRIPT).catch(() => [])) as CaptureFormLabels[];
  const scriptSrcs = (await page.evaluate(SCRIPT_SRCS_SCRIPT).catch(() => [])) as string[];
  const pageText = await page.content().catch(() => "");
  const pageHtml = input.viewport.label === "desktop" ? pageText : null;
  const responseHeaders = headerMapFrom(documentHeaders);
  const contextCookies = await context.cookies(finalUrl).catch(() => []);
  const setCookies = mergeCookieFlags(
    parseSetCookieFlags(setCookieRaw),
    flagsFromPlaywrightCookies(contextCookies),
  );
  const securityObservations = securityObservationsFrom({
    isHttps: pageIsHttps || finalUrl.startsWith("https:"),
    responseHeaders,
    setCookies,
    mixedContentUrls: [...mixedContentUrls],
  });

  let interactionChecks: LoggedInPageCapture["interactionChecks"];
  if (input.viewport.label === "desktop") {
    const deadline = new CaptureDeadline(
      Date.now() + 8_000,
      new URL(input.pageUrl).hostname,
      input.pageUrl,
      "desktop",
    );
    const checks = await runPublicScanInteractionChecks({
      page,
      pageUrl: input.pageUrl,
      pageTitle: measured.title.trim() || input.pageUrl,
      deadline,
      dedupeKeys: new Set(),
    });
    if (checks.length > 0) interactionChecks = checks;
  }

  let screenshotBase64: string | null = null;
  try {
    const buffer = await page.screenshot({ type: "jpeg", quality: 45, timeout: 5_000 });
    screenshotBase64 = buffer.toString("base64");
  } catch {
    screenshotBase64 = null;
  }
  await Promise.all(pendingScriptReads);
  await context.close();

  return {
    url: input.pageUrl,
    finalUrl,
    title: measured.title,
    viewport: input.viewport,
    screenshotBase64,
    documentStatus,
    boxes: measured.boxes,
    consoleErrors,
    failedRequests,
    links: measured.links,
    environmentKind: input.environmentKind,
    responseHeaders,
    setCookies,
    forms,
    scriptSrcs,
    redirectChain: redirectChainFrom(navigationResponse),
    securityObservations,
    pageHtml,
    interactionChecks,
  };
}

export function parseLoggedInScanBody(
  body: unknown,
):
  | {
      ok: true;
      pages: string[];
      policy: PolicyDocument;
      environmentKind: CaptureEnvironmentKind;
      storageState?: string;
      userDenyFragments: string[];
      delayMs: number;
    }
  | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "Invalid body." };
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.pages) || record.pages.some((page) => typeof page !== "string")) {
    return { ok: false, message: "pages must be a list of URLs." };
  }
  const policy = policyDocumentSchema.safeParse(record.policy);
  if (!policy.success) return { ok: false, message: "Policy document is invalid." };
  const environmentKind = record.environmentKind === "production" ? "production" : "staging";
  if (environmentKind === "production" && !policy.data.allowedRisks.includes("read_only")) {
    return { ok: false, message: "Production capture requires read_only in policy risks." };
  }
  const userDenyFragments = Array.isArray(record.denyUrlFragments)
    ? record.denyUrlFragments.filter((item): item is string => typeof item === "string").slice(0, 30)
    : [];
  const delayMs = typeof record.delayMs === "number" && record.delayMs >= 0 && record.delayMs <= 10_000 ? record.delayMs : 750;
  const storageState = typeof record.storageState === "string" ? record.storageState : undefined;
  return {
    ok: true,
    pages: record.pages,
    policy: policy.data,
    environmentKind,
    storageState,
    userDenyFragments,
    delayMs,
  };
}

/** Production scans ignore approved_staging_mutation and stay read-only in the runner. */
export function effectivePolicyForCapture(
  policy: PolicyDocument,
  environmentKind: CaptureEnvironmentKind,
): PolicyDocument {
  if (environmentKind !== "production") return policy;
  return {
    ...policy,
    allowedRisks: policy.allowedRisks.includes("read_only") ? ["read_only"] : policy.allowedRisks,
  };
}