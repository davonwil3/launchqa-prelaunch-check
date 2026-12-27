export type SecretAssetKind = "html" | "inline_script" | "script_file" | "source_map";

export type SecretDisposition = "needs_fixing" | "worth_a_look";

export type SecretSeverity = "critical" | "high" | "medium";

export type SecretLocation = {
  assetUrl: string;
  kind: SecretAssetKind;
  line: number;
  offset: number;
  /** Original source path when the hit is inside a source map. */
  sourceFile?: string;
  /** Script loaded from another registrable domain than the scanned site. */
  thirdParty?: boolean;
};

/** Stored and shown to users — never includes the full secret value. */
export type SecretFinding = {
  keyType: string;
  disposition: SecretDisposition;
  severity: SecretSeverity;
  masked: string;
  /** Full 64-character HMAC-SHA256 hex for deduplication. */
  hash: string;
  ruleId: "security.secret.exposed" | "security.secret.possible";
  locations: SecretLocation[];
  remediation: string;
  /** ~160 chars of masked context around the first location. */
  contextSnippet: string;
};

export type ScanSecretAssetInput = {
  text: string;
  assetUrl: string;
  kind: SecretAssetKind;
  /** HMAC key; when null, a deterministic test-only fallback is used (never for prod storage). */
  hashKey: Buffer | null;
  thirdParty?: boolean;
  /** When scanning source-map bundled content, map segment offsets back to an original file. */
  sourceMapFile?: string;
};