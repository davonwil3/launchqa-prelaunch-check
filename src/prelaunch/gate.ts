import type { ScanMode, FailOnLevel, RunOptions } from "./options.js";
import type { StructuredFinding } from "./structured-findings.js";
import type { CheckId } from "./check-ids.js";

const PREVIEW_NOFAIL_RULES = new Set([
  "launch.hidden.noindex_meta_robots",
  "launch.hidden.noindex_meta_googlebot",
  "launch.hidden.noindex_header",
  "launch.hidden.robots_site",
  "launch.canonical.other_host",
]);

export function applyGate(
  findings: StructuredFinding[],
  options: Pick<RunOptions, "mode" | "failOn" | "alwaysFail" | "ignore">,
): StructuredFinding[] {
  const ignore = new Set(options.ignore);
  const alwaysFail = new Set(options.alwaysFail);

  return findings.map((finding) => {
    const ignored = ignore.has(finding.checkId as CheckId) || ignore.has(finding.ruleId as CheckId);
    let failsBuild = false;

    if (!ignored && options.failOn !== "none") {
      if (finding.ruleId === "form_missing") {
        failsBuild = false;
      } else if (options.mode === "preview" && PREVIEW_NOFAIL_RULES.has(finding.ruleId)) {
        failsBuild = false;
      } else {
        if (finding.severity === "error") failsBuild = true;
        if (options.failOn === "warnings" && finding.severity === "warning") failsBuild = true;
        if (
          alwaysFail.has(finding.checkId as CheckId) ||
          alwaysFail.has(finding.ruleId as CheckId)
        ) {
          if (finding.severity !== "info") failsBuild = true;
        }
      }
    }

    return { ...finding, ignored, failsBuild };
  });
}

export function countByLevel(findings: StructuredFinding[]): { errors: number; warnings: number; failing: number } {
  let errors = 0;
  let warnings = 0;
  let failing = 0;
  for (const f of findings) {
    if (f.severity === "error") errors += 1;
    if (f.severity === "warning") warnings += 1;
    if (f.failsBuild) failing += 1;
  }
  return { errors, warnings, failing };
}