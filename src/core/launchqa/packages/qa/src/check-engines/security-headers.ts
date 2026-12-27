export type SecurityHeaderIssue = {
  code: string;
  severity: "low" | "medium" | "high";
  summary: string;
  evidence: string;
  fingerprintTarget: string;
};

function headerValues(headers: Record<string, string>, name: string): string[] {
  const target = name.toLowerCase();
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === target)
    .map(([, value]) => value);
}

function hasFrameProtection(headers: Record<string, string>): boolean {
  if (headerValues(headers, "x-frame-options").length > 0) return true;
  return headerValues(headers, "content-security-policy").some((csp) => /frame-ancestors/i.test(csp));
}

function cspIssues(csp: string): SecurityHeaderIssue[] {
  const issues: SecurityHeaderIssue[] = [];
  const lower = csp.toLowerCase();
  if (lower.includes("unsafe-inline") && !lower.includes("'nonce-") && !lower.includes("'sha")) {
    issues.push({
      code: "csp.unsafe_inline",
      severity: "medium",
      summary: "Content-Security-Policy allows unsafe-inline scripts or styles without nonces or hashes.",
      evidence: `CSP excerpt: ${csp.slice(0, 240)}`,
      fingerprintTarget: "unsafe-inline",
    });
  }
  if (/\bdefault-src\s+\*/i.test(csp) || /\bscript-src\s+\*/i.test(csp)) {
    issues.push({
      code: "csp.wildcard",
      severity: "medium",
      summary: "Content-Security-Policy uses a wildcard source for scripts or default-src.",
      evidence: `CSP excerpt: ${csp.slice(0, 240)}`,
      fingerprintTarget: "wildcard-src",
    });
  }
  if (!lower.includes("object-src")) {
    issues.push({
      code: "csp.missing_object_src",
      severity: "low",
      summary: "Content-Security-Policy has no object-src directive (plugins can fall back to default-src).",
      evidence: `CSP excerpt: ${csp.slice(0, 240)}`,
      fingerprintTarget: "object-src",
    });
  }
  return issues;
}

function hstsIssues(value: string): SecurityHeaderIssue[] {
  const issues: SecurityHeaderIssue[] = [];
  if (!/max-age=/i.test(value)) {
    issues.push({
      code: "hsts.no_max_age",
      severity: "low",
      summary: "Strict-Transport-Security is present but max-age is missing.",
      evidence: `HSTS: ${value.slice(0, 200)}`,
      fingerprintTarget: "max-age",
    });
    return issues;
  }
  const match = /max-age=(\d+)/i.exec(value);
  const maxAge = match ? Number(match[1]) : 0;
  if (maxAge > 0 && maxAge < 15_552_000) {
    issues.push({
      code: "hsts.short_max_age",
      severity: "low",
      summary: "Strict-Transport-Security max-age is shorter than 180 days.",
      evidence: `HSTS: ${value.slice(0, 200)}`,
      fingerprintTarget: `max-age-${maxAge}`,
    });
  }
  return issues;
}

/** Passive response-header review for HTML documents. */
export function analyzeSecurityResponseHeaders(input: {
  headers: Record<string, string>;
  https: boolean;
}): SecurityHeaderIssue[] {
  const headers = input.headers;
  const present = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  const issues: SecurityHeaderIssue[] = [];

  const baseline = input.https
    ? ["content-security-policy", "x-content-type-options", "referrer-policy", "strict-transport-security"]
    : ["content-security-policy", "x-content-type-options", "referrer-policy"];

  for (const name of baseline) {
    if (!present.has(name)) {
      issues.push({
        code: `header.missing.${name}`,
        severity: name === "strict-transport-security" ? "medium" : "low",
        summary: `Response is missing ${name}.`,
        evidence: `Observed headers: ${[...present].sort().slice(0, 12).join(", ") || "none"}.`,
        fingerprintTarget: name,
      });
    }
  }

  if (!present.has("permissions-policy") && !present.has("feature-policy")) {
    issues.push({
      code: "header.missing.permissions_policy",
      severity: "low",
      summary: "Response is missing Permissions-Policy (formerly Feature-Policy).",
      evidence: "No permissions-policy or feature-policy header was observed.",
      fingerprintTarget: "permissions-policy",
    });
  }

  if (!hasFrameProtection(headers)) {
    issues.push({
      code: "header.missing.frame_protection",
      severity: "low",
      summary: "Response has no X-Frame-Options or CSP frame-ancestors directive.",
      evidence: "Neither X-Frame-Options nor frame-ancestors was observed.",
      fingerprintTarget: "frame-protection",
    });
  }

  for (const csp of headerValues(headers, "content-security-policy")) {
    issues.push(...cspIssues(csp));
  }

  for (const hsts of headerValues(headers, "strict-transport-security")) {
    issues.push(...hstsIssues(hsts));
  }

  const referrer = headerValues(headers, "referrer-policy")[0];
  if (referrer && /unsafe-url/i.test(referrer)) {
    issues.push({
      code: "referrer.unsafe_url",
      severity: "medium",
      summary: "Referrer-Policy is unsafe-url, which can leak paths and query strings to other sites.",
      evidence: `Referrer-Policy: ${referrer}`,
      fingerprintTarget: "unsafe-url",
    });
  }

  const xcto = headerValues(headers, "x-content-type-options")[0];
  if (xcto && !/nosniff/i.test(xcto)) {
    issues.push({
      code: "xcto.not_nosniff",
      severity: "low",
      summary: "X-Content-Type-Options is present but is not nosniff.",
      evidence: `X-Content-Type-Options: ${xcto}`,
      fingerprintTarget: xcto,
    });
  }

  return issues;
}

export function legacyMissingSecurityHeaderLabels(headers: Record<string, string> | undefined, https: boolean): string[] {
  if (!headers) return [];
  const issues = analyzeSecurityResponseHeaders({ headers, https });
  const labels: string[] = [];
  for (const issue of issues) {
    if (!issue.code.startsWith("header.missing.")) continue;
    const name = issue.fingerprintTarget;
    if (name === "strict-transport-security") labels.push("Strict-Transport-Security (HSTS)");
    else if (name === "frame-protection") labels.push("frame protection (X-Frame-Options or CSP frame-ancestors)");
    else if (name === "permissions-policy") labels.push("Permissions-Policy");
    else if (name === "content-security-policy") labels.push("Content-Security-Policy");
    else if (name === "x-content-type-options") labels.push("X-Content-Type-Options");
    else if (name === "referrer-policy") labels.push("Referrer-Policy");
    else labels.push(name);
  }
  return labels;
}