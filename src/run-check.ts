import type { RunOptions } from "./prelaunch/options.js";
import { runPrelaunchCheck } from "./prelaunch/run.js";
import { chromiumAvailable, installBrowserCommand, installChromium } from "./prelaunch/browser.js";
import {
  buildJsonReport,
  formatJobSummary,
  printTerminalSummary,
  writeJsonReport,
} from "./report.js";
import { countByLevel } from "./prelaunch/gate.js";

export type CheckOutcome = {
  exitCode: number;
  result: "passed" | "failed" | "error";
  jsonReportPath: string;
  jsonReport?: ReturnType<typeof buildJsonReport>;
  summaryMarkdown?: string;
  outputs: {
    result: string;
    pagesChecked: string;
    errorCount: string;
    warningCount: string;
    failingCount: string;
    partial: string;
    reportPath: string;
  };
};

export async function runCheckFlow(
  options: RunOptions,
  hooks: {
    log?: (line: string) => void;
    writeSummary?: (markdown: string) => void;
    annotate?: (finding: { severity: string; message: string; title?: string }) => void;
    installBrowser?: boolean;
  },
): Promise<CheckOutcome> {
  const log = hooks.log ?? ((line: string) => process.stderr.write(`${line}\n`));

  if (hooks.installBrowser !== false) {
    const hasBrowser = await chromiumAvailable();
    if (!hasBrowser) {
      if (options.installBrowser === "auto") {
        await installChromium(log);
      } else {
        log(`Chromium is not installed. Run: ${installBrowserCommand()}`);
        return emptyErrorOutcome("");
      }
    }
  }

  const runResult = await runPrelaunchCheck(options);
  if (!runResult.ok) {
    printTerminalSummary({
      result: "error",
      pagesChecked: 0,
      pagesPlanned: options.maxPages,
      findings: [],
      message: runResult.message,
    });
    return emptyErrorOutcome(options.jsonOutputPath ?? "");
  }

  const failing = runResult.findings.some((f) => f.failsBuild);
  const result: CheckOutcome["result"] = failing ? "failed" : "passed";
  const exitCode = failing ? 1 : 0;
  const counts = countByLevel(runResult.findings);

  const json = buildJsonReport({
    options,
    report: runResult.report,
    findings: runResult.findings,
    result,
    partial: runResult.partial,
    pagesChecked: runResult.pagesChecked,
    pagesPlanned: runResult.pagesPlanned,
  });

  const jsonReportPath = options.jsonOutputPath ?? "";
  if (jsonReportPath && jsonReportPath !== "-") {
    writeJsonReport(jsonReportPath, json);
  }

  printTerminalSummary({
    result,
    pagesChecked: runResult.pagesChecked,
    pagesPlanned: runResult.pagesPlanned,
    findings: runResult.findings,
  });

  const summaryMarkdown = options.summary
    ? formatJobSummary({
        options,
        report: runResult.report,
        findings: runResult.findings,
        result,
        partial: runResult.partial,
        pagesChecked: runResult.pagesChecked,
        pagesPlanned: runResult.pagesPlanned,
      })
    : undefined;

  if (summaryMarkdown && hooks.writeSummary) {
    hooks.writeSummary(summaryMarkdown);
  }

  if (hooks.annotate) {
    for (const f of runResult.findings.filter((x) => x.failsBuild).slice(0, 10)) {
      hooks.annotate({ severity: "error", message: f.description, title: f.checkId });
    }
    for (const f of runResult.findings.filter((x) => !x.failsBuild && !x.ignored).slice(0, 10)) {
      hooks.annotate({ severity: "warning", message: f.description, title: f.checkId });
    }
  }

  return {
    exitCode,
    result,
    jsonReportPath,
    jsonReport: json,
    summaryMarkdown,
    outputs: {
      result,
      pagesChecked: String(runResult.pagesChecked),
      errorCount: String(counts.errors),
      warningCount: String(counts.warnings),
      failingCount: String(runResult.findings.filter((f) => f.failsBuild).length),
      partial: runResult.partial ? "true" : "false",
      reportPath: jsonReportPath,
    },
  };
}

function emptyErrorOutcome(reportPath: string): CheckOutcome {
  return {
    exitCode: 2,
    result: "error",
    jsonReportPath: reportPath,
    outputs: {
      result: "error",
      pagesChecked: "0",
      errorCount: "0",
      warningCount: "0",
      failingCount: "0",
      partial: "false",
      reportPath,
    },
  };
}

export async function runCheckFlowWithExecutionError(
  options: RunOptions,
  message: string,
  hooks: { writeSummary?: (markdown: string) => void },
): Promise<CheckOutcome> {
  process.stderr.write(`${message}\n`);
  const outcome = emptyErrorOutcome(options.jsonOutputPath ?? "");
  if (options.summary && hooks.writeSummary) {
    hooks.writeSummary(`## LaunchQA pre-launch check\n\n**Result:** error\n\n${message}\n`);
  }
  return outcome;
}