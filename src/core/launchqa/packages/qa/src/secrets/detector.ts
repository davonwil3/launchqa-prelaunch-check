import type {
  ScanSecretAssetInput,
  SecretDisposition,
  SecretFinding,
  SecretLocation,
  SecretSeverity,
} from "./types";
import { classifyJwtToken } from "./jwt";
import { secretValueHash } from "./hash";
import { maskSecretValue, maskSnippet } from "./mask";
import { isPlaceholderSecret } from "./placeholders";
import { remediationFor } from "./remediation";

type InternalHit = {
  keyType: string;
  disposition: SecretDisposition;
  severity: SecretSeverity;
  value: string;
  line: number;
  offset: number;
  assetUrl: string;
  kind: ScanSecretAssetInput["kind"];
  sourceFile?: string;
  thirdParty?: boolean;
};

type PatternRule = {
  keyType: string;
  pattern: RegExp;
  disposition: SecretDisposition;
  severity: SecretSeverity;
  /** Return false to skip this match (allowlist). */
  accept?: (value: string, context: string) => boolean;
};

const CONFIRMED: PatternRule[] = [
  { keyType: "stripe_secret", pattern: /sk_(live|test)_[0-9a-zA-Z]{16,}/g, disposition: "needs_fixing", severity: "critical" },
  { keyType: "stripe_restricted", pattern: /rk_(live|test)_[0-9a-zA-Z]{16,}/g, disposition: "needs_fixing", severity: "critical" },
  { keyType: "supabase_secret", pattern: /sb_secret_[A-Za-z0-9_-]{8,}/g, disposition: "needs_fixing", severity: "critical" },
  {
    keyType: "openai",
    pattern: /sk-(?:proj|svcacct)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}T3BlbkFJ[A-Za-z0-9_-]+/g,
    disposition: "needs_fixing",
    severity: "critical",
  },
  { keyType: "anthropic", pattern: /sk-ant-[A-Za-z0-9_-]{8,}/g, disposition: "needs_fixing", severity: "high" },
  { keyType: "groq", pattern: /gsk_[A-Za-z0-9]{16,}/g, disposition: "needs_fixing", severity: "high" },
  { keyType: "huggingface", pattern: /hf_[A-Za-z0-9]{20,}/g, disposition: "needs_fixing", severity: "high" },
  { keyType: "replicate", pattern: /r8_[A-Za-z0-9]{16,}/g, disposition: "needs_fixing", severity: "high" },
  { keyType: "aws_access_key", pattern: /(?:AKIA|ASIA)[0-9A-Z]{16}/g, disposition: "needs_fixing", severity: "critical" },
  {
    keyType: "github_token",
    pattern: /(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]{20,}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "private_key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g,
    disposition: "needs_fixing",
    severity: "critical",
  },
  {
    keyType: "slack_token",
    pattern: /xox[baprs]-[0-9A-Za-z-]{10,}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "sendgrid",
    pattern: /SG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "twilio",
    pattern: /SK[0-9a-fA-F]{32}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "npm_token",
    pattern: /npm_[A-Za-z0-9]{36,}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "vercel_token",
    pattern: /vercel_[A-Za-z0-9_]{24,}/g,
    disposition: "needs_fixing",
    severity: "high",
  },
  {
    keyType: "posthog_key",
    pattern: /phc_[A-Za-z0-9]{20,}/g,
    disposition: "worth_a_look",
    severity: "medium",
  },
  {
    keyType: "database_url",
    pattern: /(?:postgres|postgresql|mongodb\+srv):\/\/[^:]+:[^@\s]{4,}@[^\s"'`]+/gi,
    disposition: "needs_fixing",
    severity: "critical",
  },
];

const WORTH_LOOKING: PatternRule[] = [
  {
    keyType: "google_api_key",
    pattern: /AIza[0-9A-Za-z_-]{35}/g,
    disposition: "worth_a_look",
    severity: "medium",
  },
];

const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

const GENERIC_ASSIGNMENT =
  /(?:secret|private[_-]?key|password|passwd|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["'`]?([A-Za-z0-9+/=_-]{20,})["'`]?/gi;

const AWS_SECRET_PAIR =
  /aws[_-]?secret[_-]?access[_-]?key\s*[:=]\s*["'`]?([A-Za-z0-9/+=]{40})["'`]?/gi;

const SERVICE_ACCOUNT_JSON =
  /"type"\s*:\s*"service_account"[\s\S]{0,4000}?"private_key"\s*:\s*"-----BEGIN/g;

const STRIPE_PUBLISHABLE = /^pk_(live|test)_/;
const SUPABASE_PUBLISHABLE = /^sb_publishable_/;
const SENTRY_DSN = /^https?:\/\/[a-f0-9]+@(o\d+\.ingest|sentry\.)/i;

function lineAndOffset(text: string, index: number): { line: number; offset: number } {
  const before = text.slice(0, index);
  const line = before.split("\n").length;
  const offset = index - before.lastIndexOf("\n");
  return { line, offset };
}

function isPublicByDesign(value: string): boolean {
  if (STRIPE_PUBLISHABLE.test(value)) return true;
  if (SUPABASE_PUBLISHABLE.test(value)) return true;
  if (SENTRY_DSN.test(value)) return true;
  return false;
}

function scanJwtTokens(text: string, ctx: ScanSecretAssetInput, hits: InternalHit[]): void {
  const re = new RegExp(JWT_SHAPE.source, JWT_SHAPE.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const value = match[0];
    if (isPlaceholderSecret(value) || isPublicByDesign(value)) continue;
    const { line, offset } = lineAndOffset(text, match.index);
    const role = classifyJwtToken(value);
    if (role === "anon" || role === "authenticated" || role === "other") continue;
    if (role === "service_role") {
      hits.push({
        keyType: "supabase_service_jwt",
        disposition: "needs_fixing",
        severity: "critical",
        value,
        line,
        offset,
        assetUrl: ctx.assetUrl,
        kind: ctx.kind,
        sourceFile: ctx.sourceMapFile,
        thirdParty: ctx.thirdParty,
      });
      continue;
    }
    hits.push({
      keyType: "jwt_possible",
      disposition: "worth_a_look",
      severity: "medium",
      value,
      line,
      offset,
      assetUrl: ctx.assetUrl,
      kind: ctx.kind,
      sourceFile: ctx.sourceMapFile,
      thirdParty: ctx.thirdParty,
    });
  }
}

function runPatternRules(rules: PatternRule[], text: string, ctx: ScanSecretAssetInput, hits: InternalHit[]): void {
  for (const rule of rules) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const value = match[0];
      if (isPlaceholderSecret(value) || isPublicByDesign(value)) continue;
      if (rule.accept && !rule.accept(value, text)) continue;
      const { line, offset } = lineAndOffset(text, match.index);
      hits.push({
        keyType: rule.keyType,
        disposition: rule.disposition,
        severity: rule.severity,
        value,
        line,
        offset,
        assetUrl: ctx.assetUrl,
        kind: ctx.kind,
        sourceFile: ctx.sourceMapFile,
        thirdParty: ctx.thirdParty,
      });
    }
  }
}

function scanGenericAssignments(text: string, ctx: ScanSecretAssetInput, hits: InternalHit[]): void {
  const re = new RegExp(GENERIC_ASSIGNMENT.source, GENERIC_ASSIGNMENT.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const value = match[1] ?? "";
    if (value.length < 20 || isPlaceholderSecret(value) || isPublicByDesign(value)) continue;
    if (!looksHighEntropy(value)) continue;
    const index = match.index + match[0].indexOf(value);
    const { line, offset } = lineAndOffset(text, index);
    hits.push({
      keyType: "generic_secret",
      disposition: "worth_a_look",
      severity: "medium",
      value,
      line,
      offset,
      assetUrl: ctx.assetUrl,
      kind: ctx.kind,
      sourceFile: ctx.sourceMapFile,
      thirdParty: ctx.thirdParty,
    });
  }
}

function scanAwsSecretPairs(text: string, ctx: ScanSecretAssetInput, hits: InternalHit[]): void {
  const re = new RegExp(AWS_SECRET_PAIR.source, AWS_SECRET_PAIR.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const value = match[1] ?? "";
    if (isPlaceholderSecret(value)) continue;
    const index = match.index + match[0].indexOf(value);
    const { line, offset } = lineAndOffset(text, index);
    hits.push({
      keyType: "aws_secret_key",
      disposition: "needs_fixing",
      severity: "critical",
      value,
      line,
      offset,
      assetUrl: ctx.assetUrl,
      kind: ctx.kind,
      sourceFile: ctx.sourceMapFile,
      thirdParty: ctx.thirdParty,
    });
  }
}

function scanServiceAccountJson(text: string, ctx: ScanSecretAssetInput, hits: InternalHit[]): void {
  const re = new RegExp(SERVICE_ACCOUNT_JSON.source, SERVICE_ACCOUNT_JSON.flags);
  const match = re.exec(text);
  if (!match) return;
  const value = '"type":"service_account"…private_key"';
  const { line, offset } = lineAndOffset(text, match.index);
  hits.push({
    keyType: "google_service_account",
    disposition: "needs_fixing",
    severity: "critical",
    value,
    line,
    offset,
    assetUrl: ctx.assetUrl,
    kind: ctx.kind,
    sourceFile: ctx.sourceMapFile,
    thirdParty: ctx.thirdParty,
  });
}

function looksHighEntropy(value: string): boolean {
  if (value.length < 20) return false;
  const unique = new Set(value).size;
  if (unique < 8) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  return classes >= 3;
}

/** Scan one asset's text in memory. Raw values never leave this call except as masked findings. */
export function scanSecretAsset(input: ScanSecretAssetInput): SecretFinding[] {
  const text = input.text;
  if (!text) return [];
  const hits: InternalHit[] = [];
  runPatternRules(CONFIRMED, text, input, hits);
  runPatternRules(WORTH_LOOKING, text, input, hits);
  scanJwtTokens(text, input, hits);
  scanGenericAssignments(text, input, hits);
  scanAwsSecretPairs(text, input, hits);
  scanServiceAccountJson(text, input, hits);
  return aggregateHits(hits, text, input.hashKey);
}

export function aggregateSecretFindings(parts: SecretFinding[]): SecretFinding[] {
  const byHash = new Map<string, SecretFinding>();
  for (const finding of parts) {
    const existing = byHash.get(finding.hash);
    if (!existing) {
      byHash.set(finding.hash, { ...finding, locations: [...finding.locations] });
      continue;
    }
    for (const loc of finding.locations) {
      if (existing.locations.length >= 10) break;
      if (!existing.locations.some((item) => sameLocation(item, loc))) {
        existing.locations.push(loc);
      }
    }
  }
  return [...byHash.values()];
}

function aggregateHits(hits: InternalHit[], text: string, hashKey: Buffer | null): SecretFinding[] {
  const byHash = new Map<string, InternalHit[]>();
  for (const hit of hits) {
    const hash = secretValueHash(hit.value, hashKey);
    const list = byHash.get(hash) ?? [];
    if (list.length === 0 || list[0]?.keyType === hit.keyType) {
      list.push(hit);
      byHash.set(hash, list);
    }
  }
  const findings: SecretFinding[] = [];
  for (const group of byHash.values()) {
    const first = group[0];
    if (!first) continue;
    const hash = secretValueHash(first.value, hashKey);
    const masked = maskSecretValue(first.value, first.keyType);
    const ruleId =
      first.disposition === "needs_fixing" ? "security.secret.exposed" : "security.secret.possible";
    const locations: SecretLocation[] = group.slice(0, 10).map((hit) => ({
      assetUrl: hit.assetUrl,
      kind: hit.kind,
      line: hit.line,
      offset: hit.offset,
      sourceFile: hit.sourceFile,
      thirdParty: hit.thirdParty,
    }));
    findings.push({
      keyType: first.keyType,
      disposition: first.disposition,
      severity: first.severity,
      masked,
      hash,
      ruleId,
      locations,
      remediation: remediationFor(first.keyType, first.disposition),
      contextSnippet: maskSnippet(text, first.offset, first.offset + first.value.length),
    });
  }
  return findings;
}

function sameLocation(a: SecretLocation, b: SecretLocation): boolean {
  return (
    a.assetUrl === b.assetUrl &&
    a.kind === b.kind &&
    a.line === b.line &&
    a.offset === b.offset &&
    a.sourceFile === b.sourceFile
  );
}

export function secretFingerprintParts(finding: SecretFinding): {
  lane: "security";
  routePattern: string;
  ruleId: string;
  normalizedTarget: string;
} {
  return {
    lane: "security",
    routePattern: "/",
    ruleId: finding.ruleId,
    normalizedTarget: `${finding.keyType}|${finding.hash}`,
  };
}