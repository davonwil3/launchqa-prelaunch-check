export type CorsObservation = {
  url: string;
  ruleId: string;
  severity: "medium" | "low";
  summary: string;
  evidence: string;
  fingerprintTarget: string;
};

export function corsIssuesFromObservations(observations: CorsObservation[]): CorsObservation[] {
  const seen = new Set<string>();
  const out: CorsObservation[] = [];
  for (const item of observations) {
    const key = `${item.ruleId}|${item.fingerprintTarget}|${item.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.slice(0, 12);
}

/** Evaluate a single CORS response for passive misconfiguration signals. */
export function evaluateCorsHeaders(input: {
  requestUrl: string;
  responseUrl: string;
  allowOrigin: string | null;
  allowCredentials: string | null;
}): CorsObservation | null {
  const origin = (input.allowOrigin ?? "").trim();
  if (!origin) return null;
  const creds = (input.allowCredentials ?? "").trim().toLowerCase() === "true";
  if (origin === "*" && creds) {
    return {
      url: input.responseUrl,
      ruleId: "security.cors.wildcard_credentials",
      severity: "medium",
      summary: "Access-Control-Allow-Origin is * while Access-Control-Allow-Credentials is true.",
      evidence: `Request: ${input.requestUrl}; ACAO: *; ACAC: true`,
      fingerprintTarget: "wildcard-credentials",
    };
  }
  return null;
}