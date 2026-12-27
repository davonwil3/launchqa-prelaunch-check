/** Check IDs aligned with the hosted free pre-launch report (section 5 of the spec). */
export const ALL_CHECK_IDS = [
  "broken_links",
  "title",
  "noindex",
  "console",
  "request",
  "robots_site",
  "https_redirect",
  "meta_description",
  "canonical",
  "open_graph",
  "image_alt",
  "mixed_content",
  "mobile",
  "security_headers",
  "contact_form_setup",
] as const;

export type CheckId = (typeof ALL_CHECK_IDS)[number];

const RULE_TO_CHECK: Record<string, CheckId> = {
  link: "broken_links",
  "launch.title.missing": "title",
  "launch.hidden.noindex_meta_robots": "noindex",
  "launch.hidden.noindex_meta_googlebot": "noindex",
  "launch.hidden.noindex_header": "noindex",
  "launch.hidden.robots_site": "robots_site",
  "launch.https.no_redirect": "https_redirect",
  "launch.meta.description.missing": "meta_description",
  "launch.canonical.missing": "canonical",
  "launch.canonical.staging": "canonical",
  "launch.canonical.other_host": "canonical",
  "launch.preview.missing_both": "open_graph",
  "launch.preview.missing_og_title": "open_graph",
  "launch.preview.missing_og_image": "open_graph",
  "launch.image.missing_alt": "image_alt",
  "launch.mixed_content.http_resource": "mixed_content",
  "launch.mobile.missing_viewport_meta": "mobile",
  "launch.mobile.horizontal_overflow": "mobile",
  "launch.security.headers_advice": "security_headers",
  "launch.page.slow_full_load": "request",
};

export function checkIdForScanProblem(problem: { kind: string; ruleId: string }): CheckId | null {
  if (problem.kind === "link") return "broken_links";
  if (problem.kind === "console") return "console";
  if (problem.kind === "request") return "request";
  if (problem.kind === "launch") {
    return RULE_TO_CHECK[problem.ruleId] ?? null;
  }
  return null;
}

export function checkIdForContactFinding(id: string): CheckId {
  return "contact_form_setup";
}