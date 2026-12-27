import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { problemsFromCaptures } from "../src/core/launchqa/packages/qa/src/site-scan.js";
import { buildFreePrelaunchReport, filterFreePrelaunchProblems } from "../src/core/launchqa/packages/qa/src/free-prelaunch.js";
import { buildStructuredFindings } from "../src/prelaunch/structured-findings.js";
import { applyGate } from "../src/prelaunch/gate.js";

const FIXTURE_ORIGIN = "https://example.com";
const FIXTURE_PAGE = `${FIXTURE_ORIGIN}/`;

function desktopCapture(overrides: Record<string, unknown> = {}) {
  return {
    url: FIXTURE_PAGE,
    finalUrl: FIXTURE_PAGE,
    title: "Client",
    viewport: { width: 1280, height: 800, label: "desktop" as const },
    screenshotBase64: null,
    documentStatus: 200,
    boxes: [],
    consoleErrors: [],
    failedRequests: [],
    links: [],
    head: {
      title: "Client",
      metaDescription: "About the client.",
      canonicalHref: FIXTURE_PAGE,
      viewportMeta: "width=device-width, initial-scale=1",
      ogTitle: "Client",
      ogImage: `${FIXTURE_ORIGIN}/og.png`,
      robotsMeta: null,
      googlebotMeta: null,
      xRobotsTag: null,
    },
    responseHeaders: {
      "content-type": "text/html",
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "strict-transport-security": "max-age=31536000",
      "permissions-policy": "geolocation=()",
      "x-frame-options": "DENY",
    },
    ...overrides,
  };
}

function mobileCapture() {
  return {
    url: FIXTURE_PAGE,
    finalUrl: FIXTURE_PAGE,
    title: "Client",
    viewport: { width: 390, height: 844, label: "mobile" as const },
    screenshotBase64: null,
    documentStatus: 200,
    boxes: [],
    consoleErrors: [],
    failedRequests: [],
    links: [],
    layout: { documentScrollWidth: 390, documentClientWidth: 390, viewportInnerWidth: 390 },
  };
}

describe("check fixtures", () => {
  it("clean site produces no free-prelaunch problems", () => {
    const page = FIXTURE_PAGE;
    const captures = [desktopCapture(), mobileCapture()];
    const pages = problemsFromCaptures({ pages: [page], captures, brokenLinks: [], secretFindings: [] });
    const problems = pages.flatMap((p) => filterFreePrelaunchProblems(p.problems));
    assert.equal(problems.length, 0);
  });

  it("noindex meta robots is a warning-level finding", () => {
    const page = FIXTURE_PAGE;
    const captures = [
      desktopCapture({
        head: {
          title: "Client",
          metaDescription: "About",
          canonicalHref: FIXTURE_PAGE,
          viewportMeta: "width=device-width",
          ogTitle: "Client",
          ogImage: `${FIXTURE_ORIGIN}/og.png`,
          robotsMeta: "noindex",
          googlebotMeta: null,
          xRobotsTag: null,
        },
      }),
      mobileCapture(),
    ];
    const pages = problemsFromCaptures({ pages: [page], captures, brokenLinks: [], secretFindings: [] });
    const structured = buildStructuredFindings({ pages, siteProblems: [], contactFormPages: [] });
    const noindex = structured.find((f) => f.ruleId === "launch.hidden.noindex_meta_robots");
    assert.ok(noindex);
    assert.equal(noindex.severity, "warning");
    const gated = applyGate(structured, {
      mode: "production",
      failOn: "errors",
      alwaysFail: ["noindex"],
      ignore: [],
    });
    assert.equal(gated.find((f) => f.ruleId === "launch.hidden.noindex_meta_robots")?.failsBuild, true);
  });

  it("missing meta description is warning only under default gate", () => {
    const page = FIXTURE_PAGE;
    const captures = [
      desktopCapture({
        head: {
          title: "Client",
          metaDescription: "",
          canonicalHref: FIXTURE_PAGE,
          viewportMeta: "width=device-width",
          ogTitle: "Client",
          ogImage: `${FIXTURE_ORIGIN}/og.png`,
          robotsMeta: null,
          googlebotMeta: null,
          xRobotsTag: null,
        },
      }),
      mobileCapture(),
    ];
    const pages = problemsFromCaptures({ pages: [page], captures, brokenLinks: [], secretFindings: [] });
    const structured = buildStructuredFindings({ pages, siteProblems: [], contactFormPages: [] });
    const gated = applyGate(structured, {
      mode: "production",
      failOn: "errors",
      alwaysFail: ["noindex", "robots_site", "broken_links"],
      ignore: [],
    });
    const meta = gated.find((f) => f.ruleId === "launch.meta.description.missing");
    assert.ok(meta);
    assert.equal(meta.failsBuild, false);
  });

  it("report builder includes check status table rows", () => {
    const page = FIXTURE_PAGE;
    const pages = problemsFromCaptures({
      pages: [page],
      captures: [desktopCapture(), mobileCapture()],
      brokenLinks: [],
      secretFindings: [],
    });
    const report = buildFreePrelaunchReport({
      siteUrl: page,
      origin: FIXTURE_ORIGIN,
      scannedAt: new Date().toISOString(),
      scopeLine: "1 page",
      pages,
      siteProblems: [],
      pagesPlanned: 1,
    });
    assert.ok((report.checkStatuses?.length ?? 0) >= 14);
  });
});