const PRIVATE_KEY_HEADER =
  /-----BEGIN ([A-Z0-9 ]+)?PRIVATE KEY(?: \(RSA\))?-----/;

export function maskSecretValue(value: string, keyType?: string): string {
  if (keyType === "private_key" || PRIVATE_KEY_HEADER.test(value)) {
    const header = value.match(PRIVATE_KEY_HEADER)?.[0] ?? "PRIVATE KEY";
    const kind = header.includes("RSA")
      ? "RSA"
      : header.includes("EC")
        ? "EC"
        : header.includes("OPENSSH")
          ? "OPENSSH"
          : header.includes("ENCRYPTED")
            ? "ENCRYPTED"
            : "GENERIC";
    return `PRIVATE KEY (${kind}) …`;
  }
  if (value.length < 16) {
    const prefixEnd = value.indexOf("_");
    if (prefixEnd > 0 && prefixEnd < value.length - 1) {
      return `${value.slice(0, prefixEnd + 1)}…`;
    }
    return `${value.slice(0, Math.min(8, value.length))}…`;
  }
  const prefixLen = inferPrefixLength(value);
  const prefix = value.slice(0, prefixLen);
  const suffix = value.slice(-4);
  return `${prefix}…${suffix}`;
}

function inferPrefixLength(value: string): number {
  if (value.startsWith("github_pat_")) return 13;
  if (value.startsWith("sk_live_") || value.startsWith("sk_test_")) return 8;
  if (value.startsWith("rk_live_") || value.startsWith("rk_test_")) return 8;
  if (value.startsWith("sk-ant-")) return 8;
  if (value.startsWith("sk-proj-")) return 8;
  if (value.startsWith("sk-svcacct-")) return 13;
  if (value.startsWith("sb_secret_")) return 10;
  if (value.startsWith("AKIA") || value.startsWith("ASIA")) return 4;
  if (value.startsWith("ghp_") || value.startsWith("gho_") || value.startsWith("ghu_")) return 4;
  if (value.startsWith("ghs_") || value.startsWith("ghr_")) return 4;
  if (value.startsWith("AIza")) return 4;
  if (value.startsWith("eyJ")) return 3;
  const underscore = value.indexOf("_");
  if (underscore > 0 && underscore <= 12) return underscore + 1;
  return Math.min(8, value.length - 5);
}

const SNIPPET_REDACT_PATTERNS: RegExp[] = [
  /sk_(live|test)_[0-9a-zA-Z]{8,}/g,
  /rk_(live|test)_[0-9a-zA-Z]{8,}/g,
  /sb_secret_[A-Za-z0-9_-]{8,}/g,
  /sk-(?:proj|svcacct)-[A-Za-z0-9_-]{8,}/g,
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/g,
  /(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]{8,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(?:postgres|postgresql|mongodb\+srv):\/\/[^@\s]+:[^@\s]+@[^\s"'`]+/gi,
  /-----BEGIN[\s\S]*?PRIVATE KEY[\s\S]*?-----END[\s\S]*?PRIVATE KEY-----/g,
  /gsk_[A-Za-z0-9]{16,}/g,
  /hf_[A-Za-z0-9]{20,}/g,
  /r8_[A-Za-z0-9]{16,}/g,
  /npm_[A-Za-z0-9]{36,}/g,
  /xox[baprs]-[0-9A-Za-z-]{10,}/g,
  /SG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /SK[0-9a-fA-F]{32}/g,
  /[A-Za-z0-9/+=]{40}/g,
];

export function redactSnippet(text: string): string {
  let out = text;
  for (const pattern of SNIPPET_REDACT_PATTERNS) {
    const re = new RegExp(pattern.source, pattern.flags);
    out = out.replace(re, (match) => maskSecretValue(match));
  }
  return out
    .replace(/(api[_-]?key|secret|password|token)\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{16,}/gi, "$1=[masked]")
    .replace(/\s+/g, " ")
    .trim();
}

export function maskSnippet(text: string, start: number, end: number, max = 160): string {
  const matched = text.slice(start, end);
  const masked = maskSecretValue(matched);
  const redacted = redactSnippet(`${text.slice(0, start)}${masked}${text.slice(end)}`);
  const radius = Math.floor(max / 2);
  const anchor = redacted.indexOf(masked);
  const sliceStart = anchor >= 0 ? Math.max(0, anchor - radius) : 0;
  let snippet = redacted.slice(sliceStart, sliceStart + max);
  if (sliceStart > 0) snippet = `…${snippet}`;
  if (sliceStart + max < redacted.length) snippet = `${snippet}…`;
  if (snippet.length > max) snippet = `${snippet.slice(0, max - 1)}…`;
  return snippet;
}