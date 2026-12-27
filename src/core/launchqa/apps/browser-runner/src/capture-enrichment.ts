import { AxeBuilder } from "@axe-core/playwright";
import type { Page, Response } from "playwright";
import type {
  CaptureAxeViolation,
  CaptureCorsWarning,
  CaptureFormSecurity,
  CaptureWebVitals,
} from "../../../packages/contracts/src/scan";
import { evaluateCorsHeaders } from "../../../packages/qa/src/check-engines/cors";

/** Null means the pass did not finish, which is different from finding nothing. */
export async function captureAxeViolations(page: Page, budgetMs: number): Promise<CaptureAxeViolation[] | null> {
  const cap = Math.max(400, budgetMs);
  try {
    const result = await Promise.race([
      new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "best-practice"])
        .analyze(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("axe_timeout")), cap);
      }),
    ]);
    return result.violations.slice(0, 18).map((violation) => ({
      id: violation.id,
      impact: violation.impact ?? null,
      description: violation.description,
      help: violation.help,
      nodes: violation.nodes.slice(0, 3).map((node) => ({
        target: JSON.stringify(node.target).slice(0, 240),
        html: node.html?.slice(0, 200),
      })),
    }));
  } catch {
    return null;
  }
}

export async function captureWebVitals(page: Page): Promise<CaptureWebVitals> {
  return page
    .evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      let lcpMs: number | null = null;
      const lcpEntries = performance.getEntriesByType("largest-contentful-paint");
      if (lcpEntries.length > 0) {
        const last = lcpEntries[lcpEntries.length - 1] as PerformanceEntry & { startTime?: number };
        if (typeof last.startTime === "number") lcpMs = last.startTime;
      } else if (nav?.domContentLoadedEventEnd) {
        lcpMs = nav.domContentLoadedEventEnd;
      }
      let cls = 0;
      const clsEntries = performance.getEntriesByType("layout-shift") as Array<{
        value?: number;
        hadRecentInput?: boolean;
      }>;
      for (const entry of clsEntries) {
        if (entry.hadRecentInput) continue;
        cls += entry.value ?? 0;
      }
      let inpMs: number | null = null;
      const eventEntries = performance.getEntriesByType("event") as Array<{ duration?: number }>;
      for (const entry of eventEntries) {
        const duration = entry.duration ?? 0;
        if (duration > (inpMs ?? 0)) inpMs = duration;
      }
      return {
        lcpMs: lcpMs != null ? Math.round(lcpMs) : null,
        cls: Math.round(cls * 1000) / 1000,
        inpMs: inpMs != null ? Math.round(inpMs) : null,
      };
    })
    .catch(() => ({ lcpMs: null, cls: null, inpMs: null }));
}

export async function captureFormSecurity(page: Page): Promise<CaptureFormSecurity> {
  return page
    .evaluate(() => {
      const insecureFormActions: string[] = [];
      const passwordAutocomplete: string[] = [];
      const forms = document.querySelectorAll("form");
      for (const form of forms) {
        const action = (form.getAttribute("action") || "").trim();
        const resolved = action || window.location.href;
        if (resolved.startsWith("http://")) {
          insecureFormActions.push(resolved.slice(0, 200));
        }
        const passwords = form.querySelectorAll('input[type="password"]');
        for (const field of passwords) {
          const autocomplete = (field.getAttribute("autocomplete") || "").trim().toLowerCase();
          if (autocomplete === "off" || autocomplete === "new-password" || autocomplete === "current-password") {
            continue;
          }
          const name = field.getAttribute("name") || field.getAttribute("id") || "password";
          passwordAutocomplete.push(name.slice(0, 80));
        }
      }
      return { insecureFormActions, passwordAutocomplete };
    })
    .catch(() => ({ insecureFormActions: [], passwordAutocomplete: [] }));
}

export function corsWarningFromResponse(response: Response, pageUrl: string): CaptureCorsWarning | null {
  const type = response.request().resourceType();
  if (type !== "xhr" && type !== "fetch") return null;
  const headers = response.headers();
  const hit = evaluateCorsHeaders({
    requestUrl: response.request().url(),
    responseUrl: response.url(),
    allowOrigin: headers["access-control-allow-origin"] ?? null,
    allowCredentials: headers["access-control-allow-credentials"] ?? null,
  });
  if (!hit) return null;
  return {
    url: response.url().slice(0, 400),
    ruleId: hit.ruleId,
    summary: hit.summary,
    evidence: hit.evidence,
  };
}