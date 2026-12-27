import type { CaptureInteractionCheckResult } from "../../contracts/src/scan";
import { isDeniedScanPageUrl } from "./deny-path";
import { evaluateExplorationGuard } from "./exploration-step/guard";
import { siteWideScanFingerprint } from "./fingerprint";
import type { ScanProblem } from "./site-scan";
import type { Severity } from "./state";

export const PUBLIC_SCAN_MAX_INTERACTIONS_PER_PAGE = 8;
export const PUBLIC_SCAN_CLICK_TIMEOUT_MS = 2_000;
export const PUBLIC_SCAN_PAGE_INTERACTION_BUDGET_MS = 8_000;
export const PUBLIC_SCAN_LINK_CHECK_CONCURRENCY = 4;

export type InteractionCandidateRegion = "hero" | "header" | "pricing" | "other";

export type RawInteractionCandidate = {
  kind: "button" | "link";
  label: string;
  selector: string;
  href: string | null;
  inForm: boolean;
  inputType: string | null;
  region: InteractionCandidateRegion;
  isMainCta: boolean;
};

export const NEVER_CLICK_LABEL_RE =
  /\b(delete|remove|cancel|buy|pay|checkout|subscribe|unsubscribe|sign\s*out|log\s*out|send|book|donate)\b/i;
export const OAUTH_LABEL_RE = /\b(continue with|sign in with|log in with|connect with)\b/i;

const OAUTH_HOST_RE =
  /(accounts\.google\.com|appleid\.apple\.com|facebook\.com\/login|login\.microsoftonline\.com|auth0\.com|clerk\.|supabase\.co\/auth)/i;

export function shouldBlockNonGetDuringClick(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD";
}

export function shouldSkipMailtoOrTel(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return trimmed.startsWith("mailto:") || trimmed.startsWith("tel:");
}

export function shouldSkipClickCandidate(candidate: RawInteractionCandidate): string | null {
  if (candidate.kind === "link") return "link_uses_fetch";
  if (candidate.inForm) return "in_form";
  if ((candidate.inputType ?? "").toLowerCase() === "submit") return "submit_type";
  const label = candidate.label.trim();
  if (!label) return "no_label";
  if (NEVER_CLICK_LABEL_RE.test(label)) return "unsafe_label";
  if (OAUTH_LABEL_RE.test(label)) return "oauth_label";
  if (candidate.href && OAUTH_HOST_RE.test(candidate.href)) return "oauth_href";
  const guard = evaluateExplorationGuard({
    action: {
      kind: "click",
      target: {
        text: label,
        role: "button",
        href: candidate.href ?? undefined,
        selector: candidate.selector,
      },
    },
    tier: "live",
    siteMutationOptIn: false,
    ownerAllowsSafeChrome: true,
  });
  if (!guard.allowed) return guard.category ?? "guard";
  return null;
}

const REGION_RANK: Record<InteractionCandidateRegion, number> = {
  hero: 0,
  header: 1,
  pricing: 2,
  other: 3,
};

export function rankInteractionCandidates(candidates: readonly RawInteractionCandidate[]): RawInteractionCandidate[] {
  return [...candidates].sort((a, b) => {
    const ar = REGION_RANK[a.region] - REGION_RANK[b.region];
    if (ar !== 0) return ar;
    if (a.isMainCta !== b.isMainCta) return a.isMainCta ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

export function interactionDedupeKey(label: string, target: string): string {
  return `${label.trim().toLowerCase()}|${target.trim().toLowerCase()}`;
}

export type ClickObservation = {
  navigated: boolean;
  domChanged: boolean;
  networkActivity: boolean;
  blockedNonGet: boolean;
  ariaExpandedChanged: boolean;
  focusChanged: boolean;
  consoleError: string | null;
  navigationStatus: number | null;
};

export function classifyClickOutcome(observation: ClickObservation): CaptureInteractionCheckResult["outcome"] {
  if (
    observation.blockedNonGet &&
    !observation.navigated &&
    !observation.domChanged &&
    !observation.ariaExpandedChanged &&
    !observation.focusChanged &&
    !observation.consoleError
  ) {
    return "skipped_post";
  }
  if (observation.consoleError) return "click_error";
  if (observation.navigated && observation.navigationStatus != null && observation.navigationStatus >= 400) {
    return "error_status";
  }
  if (
    !observation.navigated &&
    !observation.domChanged &&
    !observation.networkActivity &&
    !observation.ariaExpandedChanged &&
    !observation.focusChanged &&
    !observation.consoleError
  ) {
    return "no_response";
  }
  return "ok";
}

export function severityForInteractionOutcome(
  outcome: CaptureInteractionCheckResult["outcome"],
  isMainCta: boolean,
): Severity | null {
  if (outcome === "ok" || outcome === "skipped_post" || outcome === "skipped_unsafe") return null;
  if (outcome === "click_error") return isMainCta ? "high" : "medium";
  if (outcome === "error_status") return isMainCta ? "high" : "medium";
  if (outcome === "no_response") return isMainCta ? "high" : "medium";
  if (outcome === "bad_status") return "medium";
  return "medium";
}

export function pageSectionLabel(region: InteractionCandidateRegion, pageTitle: string): string {
  if (region === "pricing") return "Pricing";
  if (region === "header") return "the header";
  if (region === "hero") return pageTitle.trim() || "the home page";
  return pageTitle.trim() || "this page";
}

export function plainInteractionTitle(input: {
  label: string;
  section: string;
  outcome: CaptureInteractionCheckResult["outcome"];
}): string {
  const quote = input.label.length > 40 ? `${input.label.slice(0, 37)}...` : input.label;
  switch (input.outcome) {
    case "no_response":
      return `The "${quote}" button on ${input.section} does nothing when clicked`;
    case "click_error":
      return `The "${quote}" button on ${input.section} triggers a JavaScript error`;
    case "error_status":
    case "bad_status":
      return `The "${quote}" link on ${input.section} leads to an error page`;
    default:
      return `Problem with the "${quote}" control on ${input.section}`;
  }
}

export type LinkStatusFetcher = (
  url: string,
  method: "HEAD" | "GET",
) => Promise<{ status: number | null; failed: boolean }>;

/** HEAD first; fall back to GET when HEAD is missing or not supported. */
export async function resolveLinkStatusHeadThenGet(
  url: string,
  fetch: LinkStatusFetcher,
): Promise<number | null> {
  const head = await fetch(url, "HEAD");
  if (!head.failed && head.status != null && head.status > 0 && head.status !== 405) {
    return head.status;
  }
  const get = await fetch(url, "GET");
  if (get.failed) return null;
  return get.status;
}

export function interactionProblemsFromChecks(input: {
  pageIndex: number;
  pageUrl: string;
  pageTitle: string;
  checks: CaptureInteractionCheckResult[];
  screenshot: string | null;
  dedupeKeys: Set<string>;
  denyPathFragments?: readonly string[];
}): ScanProblem[] {
  const problems: ScanProblem[] = [];
  const sectionFor = (check: CaptureInteractionCheckResult) =>
    check.pageSection || pageSectionLabel(check.region ?? "other", input.pageTitle);

  for (const check of input.checks) {
    if (check.outcome === "ok" || check.outcome === "skipped_post" || check.outcome === "skipped_unsafe") {
      continue;
    }
    const target = check.target || check.selector || check.label;
    const dedupe = interactionDedupeKey(check.label, target);
    if (input.dedupeKeys.has(dedupe)) continue;
    input.dedupeKeys.add(dedupe);

    if (check.kind === "link_fetch" && check.href && isDeniedScanPageUrl(check.href, input.denyPathFragments)) {
      continue;
    }

    const section = sectionFor(check);
    const severity = severityForInteractionOutcome(check.outcome, check.isMainCta === true);
    if (!severity) continue;

    const title = plainInteractionTitle({ label: check.label, section, outcome: check.outcome });
    const description =
      check.outcome === "click_error" && check.consoleError
        ? `JavaScript error: ${check.consoleError.slice(0, 200)}`
        : check.outcome === "bad_status" || check.outcome === "error_status"
          ? `The link returned HTTP ${check.status ?? "error"}.`
          : `The control did not respond in a visible way when tested.`;

    const ruleId =
      check.outcome === "no_response"
        ? "interaction.button_dead"
        : check.outcome === "click_error"
          ? "interaction.button_error"
          : check.kind === "link_fetch"
            ? "interaction.link_bad_status"
            : "interaction.button_error_page";

    problems.push({
      id: `p${input.pageIndex}-interaction-${problems.length}`,
      kind: "journey",
      description,
      severity,
      viewport: "Desktop (1280×720)",
      screenshot: input.screenshot,
      ruleId,
      element: check.selector,
      fingerprint: siteWideScanFingerprint({
        kind: "journey",
        ruleId,
        element: check.selector,
        message: dedupe,
      }),
      highlightBox: check.highlightBox ?? null,
      elementAccessibleName: check.label,
      elementRole: check.kind === "link_fetch" ? "link" : "button",
      plainTitle: title,
      plainWhere: `the “${check.label}” ${check.kind === "link_fetch" ? "link" : "button"} on ${section}`,
      plainMeasured:
        check.status != null ? `HTTP status is ${check.status}.` : null,
      plainExplanation:
        check.outcome === "no_response"
          ? "Visitors may think the site is broken when nothing visible happens after they click."
          : check.outcome === "click_error"
            ? "A JavaScript error on click can block signup, navigation, or other key tasks."
            : "Visitors who follow this link land on an error page instead of the content they expected.",
      plainFix:
        check.outcome === "no_response"
          ? `Wire the “${check.label}” control to navigate, open a menu, or update the page when clicked.`
          : check.outcome === "click_error"
            ? "Fix the script error thrown when this control is activated, then test the click again."
            : "Point this link at a working page or remove it until the destination is fixed.",
    });
  }
  return problems;
}