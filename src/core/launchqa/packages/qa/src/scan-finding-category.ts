import type { PublicScanProblemRecord } from "./state";
import { isLaunchSiteRuleId } from "./launch-basics";

/** Maps a public scan problem to inbox category filters (UX / Security / functional). */
export function findingCategoryForScanProblem(
  problem: Pick<PublicScanProblemRecord, "kind" | "ruleId">,
): "functional" | "ux" | "security" {
  if (problem.kind === "secret") return "security";
  const rule = (problem.ruleId ?? "").toLowerCase();
  if (
    rule.includes("secret") ||
    rule.includes("security.") ||
    rule.includes("tls") ||
    rule.includes("header") ||
    rule.includes("exposed")
  ) {
    return "security";
  }
  if (problem.kind === "contrast" || problem.kind === "layout") return "ux";
  if (rule.includes("webvitals") || rule.includes("slow_full_load") || rule.includes(".perf.")) {
    return "ux";
  }
  if (problem.kind === "launch" && isLaunchSiteRuleId(problem.ruleId)) {
    if (rule.includes("tls") || rule.includes("certificate") || rule.includes("security")) return "security";
    return "functional";
  }
  return "functional";
}