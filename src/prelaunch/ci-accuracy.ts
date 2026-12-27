import type { StructuredFinding } from "./structured-findings.js";
import { pageExpectedIndexable, discoveredPageKeys } from "./indexable-pages.js";
import { looksLikeContactPageUrl } from "../core/launchqa/packages/qa/src/contact-form/prelaunch-setup.js";

const BOT_BLOCKED_STATUS = new Set([401, 403, 429, 999]);

export function isDefiniteBrokenLinkStatus(status: number): boolean {
  return status === 404 || status === 410 || status >= 500;
}

export function isBotBlockedHttpStatus(status: number): boolean {
  return BOT_BLOCKED_STATUS.has(status);
}

export type CiAccuracyContext = {
  discoveredPageUrls: string[];
};

const NOINDEX_RULES = new Set([
  "launch.hidden.noindex_meta_robots",
  "launch.hidden.noindex_meta_googlebot",
  "launch.hidden.noindex_header",
]);

export function applyCiAccuracyFindings(
  findings: StructuredFinding[],
  context: CiAccuracyContext,
): StructuredFinding[] {
  const discovered = discoveredPageKeys(context.discoveredPageUrls);

  return findings
    .map((finding) => {
      let severity = finding.severity;

      if (NOINDEX_RULES.has(finding.ruleId)) {
        const pageUrl = finding.pageUrl ?? "";
        if (!pageExpectedIndexable(pageUrl, discovered)) {
          return null;
        }
      }

      if (finding.checkId === "request" && finding.description) {
        const statusMatch = /status (\d+)/.exec(finding.description);
        if (statusMatch) {
          const status = Number(statusMatch[1]);
          if (isBotBlockedHttpStatus(status)) {
            severity = "warning";
          }
        }
      }

      if (finding.checkId === "contact_form_setup" && finding.severity === "error") {
        const pageUrl = finding.pageUrl ?? "";
        if (!looksLikeContactPageUrl(pageUrl)) {
          severity = "warning";
        }
      }

      if (finding.checkId === "broken_links" && finding.description) {
        const statusMatch = /returned (\d+)/.exec(finding.description);
        if (statusMatch) {
          const status = Number(statusMatch[1]);
          if (!isDefiniteBrokenLinkStatus(status)) {
            return null;
          }
        }
      }

      return { ...finding, severity };
    })
    .filter((f): f is StructuredFinding => f !== null);
}