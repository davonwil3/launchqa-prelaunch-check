import { appendFileSync } from "node:fs";
import * as core from "@actions/core";
import { parseRunOptions, OptionsError } from "./prelaunch/options.js";
import { runCheckFlow, runCheckFlowWithExecutionError } from "./run-check.js";

async function main(): Promise<void> {
  try {
    const options = parseRunOptions({
      url: core.getInput("url"),
      confirmPermission: core.getInput("confirm-permission"),
      mode: core.getInput("mode") || undefined,
      failOn: core.getInput("fail-on") || undefined,
      alwaysFail: core.getInput("always-fail"),
      ignore: core.getInput("ignore") || undefined,
      maxPages: core.getInput("max-pages") || undefined,
      timeoutSeconds: core.getInput("timeout-seconds") || undefined,
      failOnIncomplete: core.getInput("fail-on-incomplete"),
      jsonOutputPath: core.getInput("json-output") || undefined,
      installBrowser: core.getInput("install-browser") || undefined,
      summary: core.getInput("summary"),
    });

    const outcome = await runCheckFlow(options, {
      log: (line) => core.info(line),
      writeSummary: (markdown) => {
        const summaryPath = process.env.GITHUB_STEP_SUMMARY;
        if (summaryPath) {
          appendFileSync(summaryPath, markdown);
        }
      },
      annotate: (finding) => {
        if (finding.severity === "error") {
          core.error(finding.message, { title: finding.title });
        } else {
          core.warning(finding.message, { title: finding.title });
        }
      },
      installBrowser: options.installBrowser === "auto",
    });

    core.setOutput("result", outcome.outputs.result);
    core.setOutput("pages-checked", outcome.outputs.pagesChecked);
    core.setOutput("error-count", outcome.outputs.errorCount);
    core.setOutput("warning-count", outcome.outputs.warningCount);
    core.setOutput("failing-count", outcome.outputs.failingCount);
    core.setOutput("partial", outcome.outputs.partial);
    core.setOutput("report-path", outcome.outputs.reportPath);

    if (outcome.exitCode !== 0) {
      core.setFailed(
        outcome.exitCode === 2
          ? "Pre-launch check stopped with an execution error."
          : "Pre-launch check found issues that fail your configured rules.",
      );
    }
  } catch (error) {
    const message = error instanceof OptionsError ? error.message : error instanceof Error ? error.message : String(error);
    const outcome = await runCheckFlowWithExecutionError(
      {
        url: core.getInput("url") || "",
        confirmPermission: false,
        mode: "production",
        failOn: "errors",
        alwaysFail: [],
        ignore: [],
        maxPages: 10,
        timeoutSeconds: 120,
        failOnIncomplete: true,
        installBrowser: "auto",
        summary: core.getInput("summary") !== "false",
      },
      message,
      {
        writeSummary: (markdown) => {
          const summaryPath = process.env.GITHUB_STEP_SUMMARY;
          if (summaryPath) {
            const { appendFileSync } = require("node:fs") as typeof import("node:fs");
            appendFileSync(summaryPath, markdown);
          }
        },
      },
    );
    core.setOutput("result", outcome.outputs.result);
    core.setOutput("pages-checked", outcome.outputs.pagesChecked);
    core.setOutput("error-count", outcome.outputs.errorCount);
    core.setOutput("warning-count", outcome.outputs.warningCount);
    core.setOutput("failing-count", outcome.outputs.failingCount);
    core.setOutput("partial", outcome.outputs.partial);
    core.setOutput("report-path", outcome.outputs.reportPath);
    core.setFailed(message);
    process.exit(2);
  }
}

main().catch((error) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
  process.exit(2);
});