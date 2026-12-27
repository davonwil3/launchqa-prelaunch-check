import type { PublicScanProblemRecord } from "./state";

export function whyItMattersForScanProblem(
  problem: Pick<PublicScanProblemRecord, "kind" | "ruleId">,
): string {
  const rule = (problem.ruleId ?? "").toLowerCase();
  switch (problem.kind) {
    case "secret":
      return "Exposed secrets can let someone abuse your services or data.";
    case "link":
      return "Broken links frustrate visitors and look unprofessional on a client handoff.";
    case "console":
      return "Console errors often mean something is broken even when the page looks fine.";
    case "layout":
    case "contrast":
      return "Visual problems are easy for a client to spot on common screen sizes.";
    case "launch":
      return "Launch basics affect SEO, link previews, and whether visitors trust the URL.";
    case "journey":
      if (rule.includes("console")) {
        return "Console errors on a primary path often break checkout, forms, or navigation.";
      }
      if (rule.includes("failed_request") || rule.includes("request")) {
        return "Failed requests on a user path can break buttons, assets, or API calls visitors rely on.";
      }
      if (rule.includes("blocked_action")) {
        return "When LaunchQA cannot safely complete a step, that path is untested, not necessarily broken.";
      }
      return "Primary user paths should work without console errors or failed requests on the pages checked.";
    default:
      if (rule.includes("request") || problem.kind === "request") {
        return "Failed requests can break parts of the page a visitor relies on.";
      }
      return "This problem can hurt trust and conversion on the site.";
  }
}