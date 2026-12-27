import type { LayoutChange, VisualRegion, VisualViewport } from "./state";

export type UxEffort = "S" | "M" | "L";

export type UxRecommendation = {
  page: string;
  elementLabel: string;
  selector: string;
  region: VisualRegion;
  userImpact: string;
  whyItHurts: string;
  change: string;
  exampleCopy: string | null;
  acceptance: string[];
  effort: UxEffort;
  confidence: "high" | "medium" | "low";
};

const ACTION_VERB =
  /\b(add|adjust|change|clarify|explain|increase|label|move|reduce|remove|rename|separate|set|show|split|update|widen|write)\b/i;

export function validateUxRecommendation(input: UxRecommendation): string | null {
  const selector = input.selector.trim();
  if (!selector || selector.length < 2) {
    return "A UX recommendation must name the element selector.";
  }
  if (!input.elementLabel.trim()) {
    return "A UX recommendation must include an element label.";
  }
  if (!ACTION_VERB.test(input.change)) {
    return "A UX recommendation must include a concrete action.";
  }
  if (input.acceptance.length < 1 || input.acceptance.some((line) => !line.trim())) {
    return "A UX recommendation must state how the fix will be checked.";
  }
  return null;
}

export function recommendationFromIssue(input: {
  stateKey: string;
  region: VisualRegion;
  summary: string;
  whyItMatters: string;
  rationale: string;
  acceptance: string[];
  changes: LayoutChange[];
  effort?: UxEffort;
  confidence?: UxRecommendation["confidence"];
  exampleCopy?: string | null;
}): UxRecommendation {
  const selector = input.region.selector || input.changes[0]?.selector || "";
  let change = input.rationale.trim() || describeChanges(input.changes) || input.summary.trim();
  if (!ACTION_VERB.test(change)) {
    change = describeChanges(input.changes) || `Set ${selector} so ${input.summary.trim()}`.slice(0, 240);
  }
  const rec: UxRecommendation = {
    page: input.stateKey,
    elementLabel: labelFor(selector, input.region),
    selector,
    region: input.region,
    userImpact: input.summary.trim(),
    whyItHurts: input.whyItMatters.trim(),
    change,
    exampleCopy: input.exampleCopy?.trim() ? input.exampleCopy.trim() : null,
    acceptance: input.acceptance.map((line) => line.trim()).filter(Boolean),
    effort: input.effort ?? "S",
    confidence: input.confidence ?? "high",
  };
  const problem = validateUxRecommendation(rec);
  if (problem) throw new Error(problem);
  return rec;
}

function labelFor(selector: string, region: VisualRegion): string {
  const cleaned = selector.replace(/^\[data-testid="|"\]$/g, "").trim();
  if (cleaned && cleaned !== selector) return cleaned;
  return selector || `region at ${Math.round(region.x)},${Math.round(region.y)}`;
}

function describeChanges(changes: LayoutChange[]): string {
  const first = changes[0];
  if (!first) return "";
  return `Set ${first.selector} ${first.property} to ${first.value}.`;
}