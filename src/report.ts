import { writeFileSync } from "node:fs";
import { TOOL_VERSION } from "./version.js";
import type { FreePrelaunchReportBody } from "./core/launchqa/packages/qa/src/free-prelaunch.js";
import type { StructuredFinding } from "./prelaunch/structured-findings.js";
import type { RunOptions } from "./prelaunch/options.js";
import { countByLevel } from "./prelaunch/gate.js";

export type JsonReport = {
  schemaVersion: 1;
  toolVersion: string;
  url: string;
  mode: string;
  startedAt: string;
  result: "passed" | "failed" | "error";
  partial: boolean;
  coverage: {
    pagesChecked: number;
    pagesPlanned: number;
    pagesNotChecked: string[];
    pagesFoundNotReached: string[];
    partialCoverageSummary: string | null;
  };
  checkStatuses: NonNullable<FreePrelaunchReportBody["checkStatuses"]>;
  findings: StructuredFinding[];
};

export function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildJsonReport(input: {
  options: RunOptions;
  report: FreePrelaunchReportBody;
  findings: StructuredFinding[];
  result: JsonReport["result"];
  partial: boolean;
  pagesChecked: number;
  pagesPlanned: number;
}): JsonReport {
  return {
    schemaVersion: 1,
    toolVersion: TOOL_VERSION,
    url: input.options.url,
    mode: input.options.mode,
    startedAt: input.report.scannedAt,
    result: input.result,
    partial: input.partial,
    coverage: {
      pagesChecked: input.pagesChecked,
      pagesPlanned: input.pagesPlanned,
      pagesNotChecked: input.report.pagesNotChecked ?? [],
      pagesFoundNotReached: input.report.pagesFoundNotReached ?? [],
      partialCoverageSummary: input.report.partialCoverageSummary ?? null,
    },
    checkStatuses: input.report.checkStatuses ?? [],
    findings: input.findings,
  };
}

export function writeJsonReport(path: string, json: JsonReport): void {
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`, "utf8");
}

export function formatJobSummary(input: {
  options: RunOptions;
  report: FreePrelaunchReportBody;
  findings: StructuredFinding[];
  result: JsonReport["result"];
  partial: boolean;
  pagesChecked: number;
  pagesPlanned: number;
}): string {
  const counts = countByLevel(input.findings);
  const failing = input.findings.filter((f) => f.failsBuild);
  const lines: string[] = [];
  lines.push("## LaunchQA pre-launch check");
  lines.push("");
  lines.push(`**Target:** ${escapeMarkdownCell(input.options.url)}`);
  lines.push(`**Mode:** ${input.options.mode}`);
  lines.push(`**Result:** ${input.result}`);
  lines.push(`**Pages checked:** ${input.pagesChecked} of ${input.pagesPlanned}`);
  lines.push(
    `**Findings:** ${counts.errors} errors, ${counts.warnings} warnings, ${failing.length} failing the build`,
  );
  lines.push("");

  lines.push("### Checks");
  lines.push("| Check | Result |");
  lines.push("| --- | --- |");
  for (const check of input.report.checkStatuses ?? []) {
    lines.push(`| ${escapeMarkdownCell(check.name)} | ${check.outcome} |`);
  }
  lines.push("");

  const sorted = [...input.findings].sort((a, b) => Number(b.failsBuild) - Number(a.failsBuild));
  const shown = sorted.slice(0, 50);
  lines.push("### Findings");
  lines.push("| Level | Check | Page | Problem | Suggested fix | Fails build | Ignored |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const f of shown) {
    lines.push(
      `| ${f.severity} | ${f.checkId} | ${escapeMarkdownCell(f.pageUrl ?? "")} | ${escapeMarkdownCell(f.description)} | ${escapeMarkdownCell(f.fix)} | ${f.failsBuild ? "yes" : "no"} | ${f.ignored ? "yes" : "no"} |`,
    );
  }
  if (sorted.length > 50) {
    lines.push("");
    lines.push(`${sorted.length - 50} more findings are in the JSON report.`);
  }
  lines.push("");

  if (input.report.partialCoverageSummary) {
    lines.push("### Coverage notes");
    lines.push(escapeMarkdownCell(input.report.partialCoverageSummary));
    lines.push("");
  }

  lines.push(
    "[Free pre-launch website check on LaunchQA](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)",
  );
  return `${lines.join("\n")}\n`;
}

export function printTerminalSummary(input: {
  result: JsonReport["result"];
  pagesChecked: number;
  pagesPlanned: number;
  findings: StructuredFinding[];
  message?: string;
}): void {
  const counts = countByLevel(input.findings);
  const failing = input.findings.filter((f) => f.failsBuild).length;
  const log = (line: string) => process.stderr.write(`${line}\n`);
  if (input.message) log(input.message);
  log(
    `Result: ${input.result} | Pages: ${input.pagesChecked}/${input.pagesPlanned} | Errors: ${counts.errors} | Warnings: ${counts.warnings} | Failing: ${failing}`,
  );
  for (const f of input.findings.filter((x) => x.failsBuild).slice(0, 10)) {
    log(`FAIL [${f.checkId}] ${f.pageUrl ?? "site"}: ${f.description}`);
  }
}