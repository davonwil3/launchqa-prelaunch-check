export type WebVitalsSample = {
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
};

export type WebVitalIssue = {
  ruleId: string;
  severity: "medium" | "low";
  summary: string;
  evidence: string;
  fingerprintTarget: string;
  viewportLabel: string;
};

const LCP_POOR_MS = 4_000;
const CLS_POOR = 0.25;
const INP_POOR_MS = 500;

export function webVitalIssues(sample: WebVitalsSample, viewportLabel: string): WebVitalIssue[] {
  const issues: WebVitalIssue[] = [];
  if (sample.lcpMs != null && sample.lcpMs >= LCP_POOR_MS) {
    issues.push({
      ruleId: "ux.webvitals.lcp_slow",
      severity: "medium",
      summary: `Largest Contentful Paint measured about ${Math.round(sample.lcpMs)} ms (slow on this pass).`,
      evidence: `LCP: ${Math.round(sample.lcpMs)} ms on ${viewportLabel}. Threshold used here: ${LCP_POOR_MS} ms.`,
      fingerprintTarget: `lcp-${Math.round(sample.lcpMs / 500) * 500}`,
      viewportLabel,
    });
  }
  if (sample.cls != null && sample.cls >= CLS_POOR) {
    issues.push({
      ruleId: "ux.webvitals.cls_high",
      severity: "medium",
      summary: `Cumulative Layout Shift measured ${sample.cls.toFixed(3)} (high on this pass).`,
      evidence: `CLS: ${sample.cls.toFixed(3)} on ${viewportLabel}. Threshold used here: ${CLS_POOR}.`,
      fingerprintTarget: `cls-${Math.round(sample.cls * 100)}`,
      viewportLabel,
    });
  }
  if (sample.inpMs != null && sample.inpMs >= INP_POOR_MS) {
    issues.push({
      ruleId: "ux.webvitals.inp_slow",
      severity: "low",
      summary: `Interaction to Next Paint proxy measured about ${Math.round(sample.inpMs)} ms (slow on this pass).`,
      evidence: `INP proxy: ${Math.round(sample.inpMs)} ms on ${viewportLabel}. Threshold used here: ${INP_POOR_MS} ms.`,
      fingerprintTarget: `inp-${Math.round(sample.inpMs / 100) * 100}`,
      viewportLabel,
    });
  }
  return issues;
}