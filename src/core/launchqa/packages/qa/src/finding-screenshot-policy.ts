import { PUBLIC_SCAN_PAGE_LOAD_FAILURE } from "./public-scan-page-load";

export type ScanFindingScreenshotInput = {
  kind:
    | "layout"
    | "contrast"
    | "console"
    | "request"
    | "link"
    | "secret"
    | "launch"
    | "journey";
  ruleId: string;
  description: string;
};

/** Rule ids that never need a page or element screenshot. */
export const NON_VISUAL_SCAN_RULE_IDS = new Set<string>([
  "console",
  "launch.title.missing",
  "launch.title.duplicate",
  "launch.meta.description.missing",
  "launch.canonical.missing",
  "launch.canonical.staging",
  "launch.canonical.other_host",
  "launch.hidden.noindex_meta_robots",
  "launch.hidden.noindex_meta_googlebot",
  "launch.hidden.noindex_header",
  "launch.hidden.robots_site",
  "launch.https.no_redirect",
  "launch.preview.missing_both",
  "launch.preview.missing_og_title",
  "launch.preview.missing_og_image",
  "launch.security.headers_advice",
]);

/** Prefixes for metadata, transport, and header-only checks. */
export const NON_VISUAL_SCAN_RULE_PREFIXES = [
  "human.",
  "launch.meta.",
  "launch.canonical.",
  "launch.hidden.",
  "launch.tls.",
  "launch.sitemap.",
  "launch.schema.",
  "launch.structured.",
  "launch.security.",
  "security.header.",
  "security.headers.",
  "security.cors.",
  "security.platform.",
  "security.exposed.",
  "security.directory_listing",
] as const;

const NON_VISUAL_KINDS = new Set<ScanFindingScreenshotInput["kind"]>(["console", "secret"]);

export function isNonVisualScanFinding(problem: ScanFindingScreenshotInput): boolean {
  if (NON_VISUAL_KINDS.has(problem.kind)) return true;
  const rule = (problem.ruleId ?? "").trim().toLowerCase();
  if (rule && NON_VISUAL_SCAN_RULE_IDS.has(rule)) {
    if (rule === "request" && pageLoadFailureRequest(problem.description)) return false;
    if (rule !== "request") return true;
  }
  if (problem.kind === "request") {
    return !pageLoadFailureRequest(problem.description);
  }
  for (const prefix of NON_VISUAL_SCAN_RULE_PREFIXES) {
    if (rule.startsWith(prefix)) return true;
  }
  return false;
}

function pageLoadFailureRequest(description: string): boolean {
  return (
    description.includes(PUBLIC_SCAN_PAGE_LOAD_FAILURE) ||
    /page did not load/i.test(description)
  );
}

/** Every finding gets a page screenshot ref; bytes are deduped per page capture. */
export function scanFindingNeedsScreenshot(_problem: ScanFindingScreenshotInput): boolean {
  return true;
}

/** Element outline on the shared page shot (not for metadata-only checks). */
export function scanFindingUsesElementHighlight(problem: ScanFindingScreenshotInput): boolean {
  return !isNonVisualScanFinding(problem);
}