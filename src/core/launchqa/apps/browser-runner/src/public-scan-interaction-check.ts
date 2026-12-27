import type { Page } from "playwright";
import type { CaptureInteractionCheckResult } from "../../../packages/contracts/src/scan";
import {
  PUBLIC_SCAN_CLICK_TIMEOUT_MS,
  PUBLIC_SCAN_LINK_CHECK_CONCURRENCY,
  PUBLIC_SCAN_MAX_INTERACTIONS_PER_PAGE,
  PUBLIC_SCAN_PAGE_INTERACTION_BUDGET_MS,
  classifyClickOutcome,
  interactionDedupeKey,
  pageSectionLabel,
  rankInteractionCandidates,
  resolveLinkStatusHeadThenGet,
  shouldBlockNonGetDuringClick,
  shouldSkipClickCandidate,
  shouldSkipMailtoOrTel,
  type RawInteractionCandidate,
} from "../../../packages/qa/src/public-scan-interaction-check";
import type { CaptureDeadline } from "./capture-timing";

const DISCOVER_SCRIPT = `(() => {
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 4 && rect.height >= 4 && rect.bottom > 0 && rect.right > 0;
  };
  const labelOf = (el) => {
    const aria = el.getAttribute("aria-label") || "";
    const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
    return (aria || text).slice(0, 120);
  };
  const inForm = (el) => !!el.closest("form");
  const regionOf = (el) => {
  const path = [];
    let node = el;
    while (node && path.length < 6) {
      const tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (tag) path.push(tag);
      node = node.parentElement;
    }
    const hay = path.join(" ");
    if (/\\bmain\\b|\\bhero\\b/.test(hay)) return "hero";
    if (/\\bheader\\b|\\bnav\\b/.test(hay)) return "header";
    if (/\\bpricing\\b|\\bplans\\b/.test(hay) || /pricing|plans/i.test(location.pathname)) return "pricing";
    return "other";
  };
  const selectorFor = (el) => {
    if (el.id && /^[A-Za-z][\\w:-]*$/.test(el.id)) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const parent = el.parentElement;
    if (!parent) return tag;
    const index =
      Array.prototype.filter.call(parent.children, (child) => child.tagName === el.tagName).indexOf(el) + 1;
    return tag + ":nth-of-type(" + index + ")";
  };
  const out = [];
  const seen = new Set();
  const push = (el, kind) => {
    if (!visible(el)) return;
    const label = labelOf(el);
    if (!label || label.length < 2) return;
    const href = kind === "link" ? (el.getAttribute("href") || "") : null;
    const key = label + "|" + (href || selectorFor(el));
    if (seen.has(key)) return;
    seen.add(key);
    const textLower = label.toLowerCase();
    const isMainCta = /get started|start free|try free|sign up|book demo|request demo|contact sales/.test(textLower);
    out.push({
      kind,
      label,
      selector: selectorFor(el),
      href,
      inForm: inForm(el),
      inputType: el.getAttribute("type"),
      region: regionOf(el),
      isMainCta,
    });
  };
  document.querySelectorAll("main a[href], header a[href], nav a[href], footer a[href], a[href]").forEach((el) => {
    if (el.tagName.toLowerCase() !== "a") return;
    push(el, "link");
  });
  document.querySelectorAll('button, [role="button"], input[type="button"]').forEach((el) => {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "submit") return;
    push(el, "button");
  });
  return out;
})()`;

async function boxForSelector(page: Page, selector: string) {
  return page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return null;
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }, selector)
    .catch(() => null);
}

async function domFingerprint(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const main = document.querySelector("main") ?? document.body;
      return (main?.innerHTML ?? "").length + "|" + document.querySelectorAll("[aria-expanded]").length;
    })
    .catch(() => "");
}

async function ariaExpandedSignature(page: Page): Promise<string> {
  return page
    .evaluate(() =>
      [...document.querySelectorAll("[aria-expanded]")]
        .map((el) => `${el.getAttribute("aria-expanded")}`)
        .join(","),
    )
    .catch(() => "");
}

async function runLinkChecks(input: {
  page: Page;
  pageUrl: string;
  candidates: RawInteractionCandidate[];
  pageTitle: string;
  origin: string;
  dedupe: Set<string>;
}): Promise<CaptureInteractionCheckResult[]> {
  const links = input.candidates
    .filter((c: RawInteractionCandidate) => c.kind === "link" && c.href)
    .slice(0, PUBLIC_SCAN_MAX_INTERACTIONS_PER_PAGE);
  const results: CaptureInteractionCheckResult[] = [];
  let index = 0;
  const workers = Array.from({ length: PUBLIC_SCAN_LINK_CHECK_CONCURRENCY }, async () => {
    while (index < links.length) {
      const i = index++;
      const candidate = links[i]!;
      let absolute: string;
      try {
        absolute = new URL(candidate.href!, input.pageUrl).href;
      } catch {
        continue;
      }
      if (shouldSkipMailtoOrTel(absolute)) continue;
      const dedupe = interactionDedupeKey(candidate.label, absolute);
      if (input.dedupe.has(dedupe)) continue;
      input.dedupe.add(dedupe);
      const status = await resolveLinkStatusHeadThenGet(absolute, async (url, method) => {
        try {
          const response = await input.page.request.fetch(url, {
            method,
            maxRedirects: 5,
            timeout: 5_000,
          });
          return { status: response.status(), failed: false };
        } catch {
          return { status: null, failed: true };
        }
      });
      const outcome =
        status == null ? "ok" : status >= 400 ? (status >= 500 ? "error_status" : "bad_status") : "ok";
      if (outcome === "ok") continue;
      results.push({
        kind: "link_fetch",
        label: candidate.label,
        pageSection: pageSectionLabel(candidate.region, input.pageTitle),
        region: candidate.region,
        target: absolute,
        href: absolute,
        selector: candidate.selector,
        isMainCta: candidate.isMainCta,
        outcome,
        status,
        highlightBox: await boxForSelector(input.page, candidate.selector),
      });
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runPublicScanInteractionChecks(input: {
  page: Page;
  pageUrl: string;
  pageTitle: string;
  deadline: CaptureDeadline;
  dedupeKeys: Set<string>;
}): Promise<CaptureInteractionCheckResult[]> {
  const budget = Math.min(
    PUBLIC_SCAN_PAGE_INTERACTION_BUDGET_MS,
    input.deadline.remainingMs() - 500,
  );
  if (budget < 1_500) return [];

  const discovered = (await input.page.evaluate(DISCOVER_SCRIPT).catch(() => [])) as RawInteractionCandidate[];
  const ranked = rankInteractionCandidates(discovered);
  const linkResults = await runLinkChecks({
    page: input.page,
    pageUrl: input.pageUrl,
    candidates: ranked,
    pageTitle: input.pageTitle,
    origin: new URL(input.pageUrl).origin,
    dedupe: input.dedupeKeys,
  });

  const clickables = ranked
    .filter((c) => c.kind === "button")
    .filter((c) => !shouldSkipClickCandidate(c))
    .slice(0, PUBLIC_SCAN_MAX_INTERACTIONS_PER_PAGE);

  const clickResults: CaptureInteractionCheckResult[] = [];
  const started = Date.now();

  const clickNetwork = { blockedNonGet: false, networkActivity: false };
  const blockNonGetRoute = async (route: {
    request: () => { method: () => string };
    abort: () => Promise<void>;
    continue: () => Promise<void>;
  }) => {
    const method = route.request().method();
    if (shouldBlockNonGetDuringClick(method)) {
      clickNetwork.networkActivity = true;
      clickNetwork.blockedNonGet = true;
      await route.abort();
      return;
    }
    await route.continue();
  };
  await input.page.route("**/*", blockNonGetRoute);

  try {
  for (const candidate of clickables) {
    if (Date.now() - started > budget) break;
    const target = candidate.href ?? candidate.selector;
    const dedupe = interactionDedupeKey(candidate.label, target);
    if (input.dedupeKeys.has(dedupe)) continue;

    const section = pageSectionLabel(candidate.region, input.pageTitle);
    const beforeUrl = input.page.url();
    const beforeDom = await domFingerprint(input.page);
    const beforeAria = await ariaExpandedSignature(input.page);
    const beforeFocus = await input.page
      .evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.tagName : ""))
      .catch(() => "");

    clickNetwork.blockedNonGet = false;
    clickNetwork.networkActivity = false;
    const consoleErrors: string[] = [];
    const onConsole = (msg: { type: () => string; text: () => string }) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
    };
    const onRequest = (request: { method: () => string }) => {
      const method = request.method();
      if (method === "GET" || method === "HEAD") return;
      clickNetwork.networkActivity = true;
    };
    input.page.on("console", onConsole);
    input.page.on("request", onRequest);

    let navigationStatus: number | null = null;
    try {
      await input.page.locator(candidate.selector).first().click({
        timeout: PUBLIC_SCAN_CLICK_TIMEOUT_MS,
        noWaitAfter: false,
      });
      await input.page.waitForTimeout(200);
      const response = input.page
        .waitForResponse((res) => res.request().isNavigationRequest(), { timeout: 800 })
        .catch(() => null);
      const nav = await response;
      if (nav) navigationStatus = nav.status();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      consoleErrors.push(message.slice(0, 200));
    } finally {
      input.page.off("console", onConsole);
      input.page.off("request", onRequest);
    }

    const afterUrl = input.page.url();
    const navigated = afterUrl !== beforeUrl;
    const afterDom = await domFingerprint(input.page);
    const afterAria = await ariaExpandedSignature(input.page);
    const afterFocus = await input.page
      .evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.tagName : ""))
      .catch(() => "");

    const observation = {
      navigated,
      domChanged: afterDom !== beforeDom,
      networkActivity: clickNetwork.networkActivity,
      blockedNonGet: clickNetwork.blockedNonGet,
      ariaExpandedChanged: afterAria !== beforeAria,
      focusChanged: afterFocus !== beforeFocus,
      consoleError: consoleErrors[0] ?? null,
      navigationStatus,
    };
    const outcome = classifyClickOutcome(observation);

    if (outcome === "skipped_post") {
      clickResults.push({
        kind: "button_click",
        label: candidate.label,
        pageSection: section,
        region: candidate.region,
        target,
        href: candidate.href,
        selector: candidate.selector,
        isMainCta: candidate.isMainCta,
        outcome,
        skipNote: "Skipped: this button sends data",
        highlightBox: await boxForSelector(input.page, candidate.selector),
      });
    } else if (outcome !== "ok") {
      input.dedupeKeys.add(dedupe);
      clickResults.push({
        kind: "button_click",
        label: candidate.label,
        pageSection: section,
        region: candidate.region,
        target,
        href: candidate.href,
        selector: candidate.selector,
        isMainCta: candidate.isMainCta,
        outcome,
        status: navigationStatus,
        consoleError: observation.consoleError,
        highlightBox: await boxForSelector(input.page, candidate.selector),
      });
    } else {
      input.dedupeKeys.add(dedupe);
    }

    await input.page.keyboard.press("Escape").catch(() => undefined);
    if (navigated) {
      await input.page.goBack({ waitUntil: "domcontentloaded", timeout: 4_000 }).catch(async () => {
        await input.page.goto(input.pageUrl, { waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => undefined);
      });
    }
  }
  } finally {
    await input.page.unroute("**/*", blockNonGetRoute);
  }

  return [...linkResults, ...clickResults];
}