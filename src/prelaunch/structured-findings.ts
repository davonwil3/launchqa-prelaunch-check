import {
  filterFreePrelaunchProblems,
  fixHintForProblem,
} from "../core/launchqa/packages/qa/src/free-prelaunch.js";
import type { SetupFinding } from "../core/launchqa/packages/qa/src/contact-form/setup-checks.js";
import type { ScanPageResult } from "../core/launchqa/packages/qa/src/site-scan.js";
import { checkIdForContactFinding, checkIdForScanProblem } from "./check-ids.js";

export type FindingLevel = "error" | "warning" | "info";

export type StructuredFinding = {
  checkId: string;
  ruleId: string;
  severity: FindingLevel;
  pageUrl: string | null;
  description: string;
  fix: string;
  ignored: boolean;
  failsBuild: boolean;
};

function scanSeverityToLevel(severity: string): FindingLevel {
  if (severity === "critical" || severity === "high") return "error";
  if (severity === "medium" || severity === "low") return "warning";
  return "warning";
}

function contactSeverityToLevel(finding: SetupFinding): FindingLevel {
  if (finding.id === "form_missing") return "info";
  if (finding.severity === "problem") return "error";
  if (finding.severity === "warning") return "warning";
  return "info";
}

export function buildStructuredFindings(input: {
  pages: ScanPageResult[];
  siteProblems: ScanPageResult["problems"];
  contactFormPages: Array<{ pageUrl: string; pageTitle: string; findings: SetupFinding[] }>;
}): StructuredFinding[] {
  const rows: StructuredFinding[] = [];

  for (const problem of filterFreePrelaunchProblems(input.siteProblems)) {
    const checkId = checkIdForScanProblem(problem);
    if (!checkId) continue;
    rows.push({
      checkId,
      ruleId: problem.ruleId,
      severity: scanSeverityToLevel(problem.severity),
      pageUrl: null,
      description: problem.description,
      fix: fixHintForProblem(problem, null),
      ignored: false,
      failsBuild: false,
    });
  }

  for (const page of input.pages) {
    for (const problem of filterFreePrelaunchProblems(page.problems)) {
      const checkId = checkIdForScanProblem(problem);
      if (!checkId) continue;
      rows.push({
        checkId,
        ruleId: problem.ruleId,
        severity: scanSeverityToLevel(problem.severity),
        pageUrl: page.url,
        description: problem.description,
        fix: fixHintForProblem(problem, page.url),
        ignored: false,
        failsBuild: false,
      });
    }
  }

  for (const section of input.contactFormPages) {
    for (const finding of section.findings) {
      if (finding.severity === "passed") continue;
      const level = contactSeverityToLevel(finding);
      rows.push({
        checkId: checkIdForContactFinding(finding.id),
        ruleId: finding.id,
        severity: level,
        pageUrl: section.pageUrl,
        description: finding.explanation,
        fix: finding.fix,
        ignored: false,
        failsBuild: false,
      });
    }
  }

  return rows;
}