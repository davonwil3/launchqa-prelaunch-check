import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeHtml, escapeMarkdownCell, formatJobSummary } from "../src/report.js";

describe("report escaping", () => {
  it("escapes markdown table pipes", () => {
    assert.equal(escapeMarkdownCell("a | b"), "a \\| b");
  });

  it("escapes html", () => {
    assert.equal(escapeHtml("<script>"), "&lt;script&gt;");
  });

  it("summary does not break on hostile title", () => {
    const md = formatJobSummary({
      options: {
        url: "https://example.com",
        confirmPermission: true,
        mode: "production",
        failOn: "errors",
        alwaysFail: [],
        ignore: [],
        maxPages: 1,
        timeoutSeconds: 120,
        failOnIncomplete: true,
        installBrowser: "false",
        summary: true,
      },
      report: {
        siteUrl: "https://example.com",
        origin: "https://example.com",
        scannedAt: new Date().toISOString(),
        scopeLine: "1 page",
        summaryLine: "ok",
        pages: [],
        siteFindings: [],
        checksPerformed: [],
        checkStatuses: [{ id: "title", name: "Title | check", outcome: "passed", detailAnchorId: null }],
        partialCoverageSummary: null,
      },
      findings: [
        {
          checkId: "console",
          ruleId: "console",
          severity: "error",
          pageUrl: "https://example.com",
          description: "Error: ${{ secrets.TOKEN }}",
          fix: "fix",
          ignored: false,
          failsBuild: true,
        },
      ],
      result: "failed",
      partial: false,
      pagesChecked: 1,
      pagesPlanned: 1,
    });
    assert.match(md, /\\\|/);
    assert.doesNotMatch(md, /<script>/);
  });
});