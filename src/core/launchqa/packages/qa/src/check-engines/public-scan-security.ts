import type { PublicPageCapture } from "../../../contracts/src/scan";
import type { Severity } from "../state";
import type { LaunchProblem } from "../launch-basics";
import { findingFingerprint } from "../fingerprint";
import { launchProblem } from "../launch-basics";
import type { PassiveProbeHit } from "./passive-probes";
import type { CorsObservation } from "./cors";
import type { PlatformConfigReview } from "./platform-config";
import { analyzeSecurityResponseHeaders } from "./security-headers";
import { isSuppressedFinding } from "./suppressions";

function launchSecurityProblem(
  pageIndex: number,
  pageUrl: string,
  input: {
    ruleId: string;
    description: string;
    severity: Severity;
    viewport: string | null;
    element: string | null;
    fingerprintMessage: string;
  },
): LaunchProblem {
  return launchProblem(pageIndex, input.ruleId, {
    pageUrl,
    description: input.description,
    severity: input.severity,
    viewport: input.viewport,
    screenshot: null,
    ruleId: input.ruleId,
    element: input.element,
  });
}

function metaContentSecurityPolicies(html: string | null | undefined): string[] {
  if (!html) return [];
  const matches = [
    ...html.matchAll(
      /<meta[^>]+http-equiv=["']content-security-policy["'][^>]*content=["']([^"']+)["'][^>]*>/gi,
    ),
    ...html.matchAll(
      /<meta[^>]+content=["']([^"']+)["'][^>]*http-equiv=["']content-security-policy["'][^>]*>/gi,
    ),
  ];
  return matches.map((match) => match[1]!.trim()).filter(Boolean);
}

function mergeHeadersWithMetaCsp(
  headers: Record<string, string>,
  html: string | null | undefined,
): Record<string, string> {
  const meta = metaContentSecurityPolicies(html);
  if (meta.length === 0) return headers;
  const merged = { ...headers };
  const existing = merged["content-security-policy"];
  const combined = [...(existing ? [existing] : []), ...meta].join("; ");
  merged["content-security-policy"] = combined;
  return merged;
}

export function securityHeaderProblemsFromCapture(
  pageIndex: number,
  pageUrl: string,
  desktop: PublicPageCapture | undefined,
): LaunchProblem[] {
  if (!desktop?.responseHeaders || desktop.documentHeadersEvaluated === false) return [];
  const https = (desktop.finalUrl || pageUrl).startsWith("https:");
  const headers = mergeHeadersWithMetaCsp(desktop.responseHeaders, desktop.pageHtml ?? null);
  const issues = analyzeSecurityResponseHeaders({ headers, https });
  const problems: LaunchProblem[] = [];
  const routePattern = "/";
  for (const issue of issues) {
    if (issue.code === "header.missing.strict-transport-security" || issue.code.startsWith("header.missing.")) {
      continue;
    }
    const ruleId = `launch.security.${issue.code.replace(/\./g, "_")}`;
    const description = `${issue.summary} Evidence: ${issue.evidence}`.slice(0, 500);
    if (isSuppressedFinding({ ruleId, description, pageUrl })) continue;
    problems.push(
      launchSecurityProblem(pageIndex, pageUrl, {
        ruleId,
        description,
        severity: issue.severity,
        viewport: "Desktop",
        element: issue.fingerprintTarget,
        fingerprintMessage: issue.fingerprintTarget,
      }),
    );
  }
  if (problems.length > 0) {
    void routePattern;
  }
  return problems;
}

export function siteWideProbeProblems(
  probes: PassiveProbeHit[],
  origin: string,
): LaunchProblem[] {
  return probes.map((probe, index) => ({
    id: `launch-site-probe-${index}`,
    description: `${probe.summary} Evidence: ${probe.evidence}`,
    severity: probe.severity,
    viewport: null,
    screenshot: null,
    ruleId: probe.ruleId,
    element: probe.path,
    fingerprint: findingFingerprint({
      kind: "launch",
      routePattern: "/",
      ruleId: probe.ruleId,
      element: probe.path,
      message: probe.fingerprintTarget,
    }),
  }));
}

export function corsProblems(pageIndex: number, pageUrl: string, observations: CorsObservation[]): LaunchProblem[] {
  return observations.map((item, index) =>
    launchSecurityProblem(pageIndex, pageUrl, {
      ruleId: item.ruleId,
      description: `${item.summary} ${item.evidence}`,
      severity: item.severity,
      viewport: "Desktop",
      element: item.url,
      fingerprintMessage: item.fingerprintTarget,
    }),
  );
}

export function platformConfigProblems(
  pageIndex: number,
  pageUrl: string,
  reviews: PlatformConfigReview[],
): LaunchProblem[] {
  return reviews.map((review) =>
    launchSecurityProblem(pageIndex, pageUrl, {
      ruleId: review.ruleId,
      description: `${review.summary} ${review.evidence}`,
      severity: review.severity,
      viewport: "Desktop",
      element: review.fingerprintTarget,
      fingerprintMessage: review.fingerprintTarget,
    }),
  );
}

export function formSecurityProblems(
  pageIndex: number,
  pageUrl: string,
  input: {
    insecureFormActions: string[];
    passwordAutocomplete: string[];
  },
): LaunchProblem[] {
  const problems: LaunchProblem[] = [];
  for (const action of input.insecureFormActions.slice(0, 3)) {
    problems.push(
      launchSecurityProblem(pageIndex, pageUrl, {
        ruleId: "security.form.http_action",
        description: `A form posts to an insecure http:// action (${action}). Browsers may block or warn on HTTPS pages.`,
        severity: "high",
        viewport: "Desktop",
        element: action,
        fingerprintMessage: action,
      }),
    );
  }
  for (const field of input.passwordAutocomplete.slice(0, 3)) {
    problems.push(
      launchSecurityProblem(pageIndex, pageUrl, {
        ruleId: "security.form.password_autocomplete",
        description: `Password field ${field} allows autocomplete without an explicit secure policy (autocomplete is not "off" or "new-password").`,
        severity: "low",
        viewport: "Desktop",
        element: field,
        fingerprintMessage: field,
      }),
    );
  }
  return problems;
}