import { executeFreePrelaunchScan } from "../core/launchqa/src/lib/tools/pre-launch-website-check/run-scan.js";
import type { FreePrelaunchReportBody } from "../core/launchqa/packages/qa/src/free-prelaunch.js";
import { defaultResolver } from "../core/launchqa/packages/policy/src/verify.js";
import { createLocalCapturer } from "./capture.js";
import type { RunOptions } from "./options.js";
import { buildStructuredFindings, type StructuredFinding } from "./structured-findings.js";
import { applyGate } from "./gate.js";
import { applyCiAccuracyFindings } from "./ci-accuracy.js";

export type RunResult =
  | {
      ok: true;
      report: FreePrelaunchReportBody;
      findings: StructuredFinding[];
      partial: boolean;
      pagesChecked: number;
      pagesPlanned: number;
    }
  | { ok: false; code: "execution"; message: string; partial?: boolean };

export async function runPrelaunchCheck(options: RunOptions): Promise<RunResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutSeconds * 1000);
  const capture = createLocalCapturer();

  try {
    const outcome = await executeFreePrelaunchScan({
      url: options.url,
      capture,
      resolver: defaultResolver,
      signal: controller.signal,
      pageLimit: options.maxPages,
    });

    if (!outcome.ok) {
      return { ok: false, code: "execution", message: outcome.message };
    }

    const report = outcome.report;
    const pagesChecked = outcome.snapshot.pages.length;
    const pagesPlanned = report.pagesPlanned ?? options.maxPages;

    if (pagesChecked === 0) {
      return {
        ok: false,
        code: "execution",
        message: "No pages were checked. The site may block crawlers in robots.txt or the URL may be unreachable.",
      };
    }

    const partial = Boolean(report.partialTimeout) || (report.pagesNotChecked?.length ?? 0) > 0;

    if (partial && options.failOnIncomplete) {
      return {
        ok: false,
        code: "execution",
        message:
          report.partialCoverageSummary ??
          "Scan was partial (timeout, failed capture, or not all planned pages were checked).",
        partial: true,
      };
    }

    const structured = applyCiAccuracyFindings(
      buildStructuredFindings({
        pages: outcome.snapshot.pages,
        siteProblems: outcome.snapshot.siteProblems,
        contactFormPages: outcome.snapshot.contactFormPages,
      }),
      { discoveredPageUrls: outcome.snapshot.discoveredPageUrls },
    );
    const findings = applyGate(structured, options);

    return {
      ok: true,
      report,
      findings,
      partial,
      pagesChecked,
      pagesPlanned,
    };
  } finally {
    clearTimeout(timeout);
  }
}