/** Known false-positive patterns for public-scan findings (rule + optional host substring). */
export type FindingSuppression = {
  ruleId: string;
  hostIncludes?: string;
  descriptionIncludes?: string;
};

const SUPPRESSIONS: FindingSuppression[] = [
  {
    ruleId: "request",
    descriptionIncludes: "favicon.ico",
  },
  {
    ruleId: "console",
    hostIncludes: "cloudflare.com",
    descriptionIncludes: "cloudflare",
  },
  {
    ruleId: "launch.security.headers_advice",
    hostIncludes: "localhost",
  },
];

export function isSuppressedFinding(input: {
  ruleId: string;
  description: string;
  pageUrl: string;
}): boolean {
  let host = "";
  try {
    host = new URL(input.pageUrl).hostname.toLowerCase();
  } catch {
    host = input.pageUrl.toLowerCase();
  }
  const description = input.description.toLowerCase();
  for (const rule of SUPPRESSIONS) {
    if (rule.ruleId !== input.ruleId) continue;
    if (rule.hostIncludes && !host.includes(rule.hostIncludes.toLowerCase())) continue;
    if (rule.descriptionIncludes && !description.includes(rule.descriptionIncludes.toLowerCase())) continue;
    return true;
  }
  return false;
}