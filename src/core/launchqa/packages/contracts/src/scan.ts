export type CaptureSecretLocation = {
  assetUrl: string;
  kind: "html" | "inline_script" | "script_file" | "source_map";
  line: number;
  offset: number;
  sourceFile?: string;
  thirdParty?: boolean;
};

/** Masked secret hit from a scan. The full key value is never included. */
export type CaptureSecretFinding = {
  keyType: string;
  disposition: "needs_fixing" | "worth_a_look";
  severity: "critical" | "high" | "medium";
  masked: string;
  hash: string;
  ruleId: "security.secret.exposed" | "security.secret.possible";
  locations: CaptureSecretLocation[];
  remediation: string;
  contextSnippet: string;
};

export type CaptureSecretScanMeta = {
  skippedAssets: Array<{ url: string; reason: string }>;
};

export type CaptureContactFormSetupFinding = {
  id: string;
  severity: "problem" | "warning" | "info" | "passed";
  title: string;
  explanation: string;
  fix: string;
  evidence: string | null;
};

/** Small contact-form analysis summary from the runner (no page HTML). */
export type CaptureContactFormSetupSummary = {
  findings: CaptureContactFormSetupFinding[];
  embeddedProvider: string | null;
  htmlFormPresent: boolean;
  mailtoPresent: boolean;
};

/** One viewport of a read-only public page. The runner fills this; checks do not browse. */
export type PublicPageCapture = {
  url: string;
  finalUrl: string;
  title: string;
  viewport: { width: number; height: number; label: "desktop" | "mobile" };
  screenshotBase64: string | null;
  documentStatus: number | null;
  boxes: PublicScanBox[];
  consoleErrors: string[];
  failedRequests: Array<{ url: string; status: number | null; error: string | null }>;
  links: Array<{ href: string; text: string }>;
  /** Populated on the desktop viewport only; identical HTML is not duplicated on mobile. */
  pageHtml?: string | null;
  /** Desktop-only contact form setup summary; HTML is not kept after capture. */
  contactFormSetup?: CaptureContactFormSetupSummary | null;
  /** Desktop-only head facts for launch basics (small; raw HTML is not kept after the secret scan). */
  head?: CapturePageHead | null;
  layout?: {
    documentScrollWidth: number;
    documentClientWidth: number;
    viewportInnerWidth: number;
  } | null;
  /** Desktop main-document response headers (names lowercased). */
  responseHeaders?: Record<string, string>;
  /** False when the main document response headers were not observed (checks should skip, not pass). */
  documentHeadersEvaluated?: boolean;
  /** Insecure subresource URLs seen on an HTTPS page (desktop pass). */
  mixedContentUrls?: string[];
  /** Meaningful images without alt text (desktop pass; capped in runner). */
  imagesMissingAlt?: Array<{ src: string }>;
  /** Main document reached DOMContentLoaded but the full load event did not finish in time. */
  slowFullLoad?: boolean;
  axeViolations?: CaptureAxeViolation[];
  webVitals?: CaptureWebVitals;
  corsWarnings?: CaptureCorsWarning[];
  formSecurity?: CaptureFormSecurity;
  platformReviews?: CapturePlatformReview[];
  /** Set when the runner gave up on this page; the page is not checked, so it yields no findings. */
  skippedReason?: string;
  /** Third-party hosts the page asked for that the scan did not load. */
  blockedHosts?: string[];
  /** Short webm from a confirmation capture (base64, omitted after persistence as lqscanrec:<id>). */
  clipWebmBase64?: string | null;
  /** Small screenshots of the elements findings point at, taken from the same loaded page. */
  crops?: CaptureElementCrop[];
  /** Element bounding boxes measured in-page when not present in the sampled `boxes` list. */
  elementHighlightBoxes?: Array<{
    element: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  /** Desktop pass: safe button clicks and plain link status checks. */
  interactionChecks?: CaptureInteractionCheckResult[];
  /** Desktop pass: broken or oversized images (capped in runner). */
  imageDiagnostics?: CaptureImageDiagnostic[];
  /** Desktop pass: form accessibility signals (look-only). */
  formFields?: CaptureFormFieldIssue[];
};

export type CaptureImageDiagnostic = {
  selector: string;
  src: string;
  alt: string;
  naturalWidth: number;
  naturalHeight: number;
  displayWidth: number;
  displayHeight: number;
  broken: boolean;
};

export type CaptureFormFieldIssue = {
  selector: string;
  name: string;
  type: string;
  hasLabel: boolean;
  required: boolean;
  requiredHint: boolean;
  disabledSubmit: boolean;
  disabledReason: boolean;
};

export type CaptureInteractionCheckResult = {
  kind: "button_click" | "link_fetch";
  label: string;
  pageSection: string;
  region?: "hero" | "header" | "pricing" | "other";
  target: string;
  href: string | null;
  selector: string;
  isMainCta?: boolean;
  outcome:
    | "ok"
    | "skipped_post"
    | "skipped_unsafe"
    | "no_response"
    | "click_error"
    | "error_status"
    | "bad_status";
  status?: number | null;
  consoleError?: string | null;
  skipNote?: string | null;
  highlightBox?: { x: number; y: number; width: number; height: number } | null;
};

export type CaptureElementCrop = { element: string; screenshotBase64: string };

export type CaptureAxeViolation = {
  id: string;
  impact: string | null;
  description: string;
  help: string;
  nodes: Array<{ target: string | string[]; html?: string }>;
};

export type CaptureCorsWarning = {
  url: string;
  ruleId: string;
  summary: string;
  evidence: string;
};

export type CaptureFormSecurity = {
  insecureFormActions: string[];
  passwordAutocomplete: string[];
};

export type CapturePlatformReview = {
  ruleId: string;
  severity: "medium" | "low";
  summary: string;
  evidence: string;
  fingerprintTarget: string;
};

export type CaptureWebVitals = {
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
};

export type CapturePageHead = {
  title: string;
  metaDescription: string | null;
  canonicalHref: string | null;
  viewportMeta: string | null;
  ogTitle: string | null;
  ogImage: string | null;
  robotsMeta: string | null;
  googlebotMeta: string | null;
  xRobotsTag: string | null;
};

export type CaptureEnvironmentKind = "staging" | "production";

export type CaptureRedirectHop = {
  url: string;
  status: number | null;
};

export type CaptureFormLabels = {
  action: string;
  method: string;
  labels: string[];
};

export type CaptureSetCookieFlag = {
  name: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None" | null;
};

export type SecurityObservation =
  | { kind: "missing_header"; header: string }
  | { kind: "insecure_cookie"; name: string; flags: string[] }
  | { kind: "mixed_content"; url: string };

/** Logged-in read-only page capture. Extends the public capture with raw lane material and security observations. */
export type LoggedInPageCapture = PublicPageCapture & {
  environmentKind: CaptureEnvironmentKind;
  responseHeaders: Record<string, string>;
  setCookies: CaptureSetCookieFlag[];
  forms: CaptureFormLabels[];
  scriptSrcs: string[];
  redirectChain: CaptureRedirectHop[];
  securityObservations: SecurityObservation[];
  secretFindings?: CaptureSecretFinding[];
  secretScan?: CaptureSecretScanMeta;
  denied?: boolean;
};

export type SecretScanEnvelope = {
  secretFindings: CaptureSecretFinding[];
  secretScan: CaptureSecretScanMeta;
};

export type PublicScanCaptureBundle = {
  captures: PublicPageCapture[];
  /** Second loads of pages with critical or high findings. Present only when the runner rechecks inline. */
  rechecks?: PublicPageCapture[];
  /** How many pages the runner can take in the next call. Absent on runners that only load one at a time. */
  pagesAtOnce?: number;
  secretFindings?: CaptureSecretFinding[];
  secretScan?: CaptureSecretScanMeta;
};

export type PublicScanBox = {
  id: string;
  selector: string;
  role: string | null;
  name: string | null;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scrollWidth?: number;
  scrollHeight?: number;
  clipped?: boolean;
  color?: string | null;
  background?: string | null;
  fontSize?: number | null;
  interactive?: boolean;
  overflowX?: string | null;
  overflowY?: string | null;
  textOverflow?: string | null;
  whiteSpace?: string | null;
  opacity?: number | null;
  pointerEvents?: string | null;
  disabled?: boolean;
  ariaDisabled?: boolean;
  ariaHidden?: boolean;
  position?: string | null;
  clip?: string | null;
  lineClamp?: number | null;
  transform?: string | null;
  /** False when computed foreground could not be resolved to a solid sRGB color. */
  foregroundMeasurable?: boolean;
  /** False when an effective background could not be resolved behind the text. */
  backgroundMeasurable?: boolean;
  /** elementFromPoint at the control center (and sample points) hit this element or a descendant. */
  visibleAtCenter?: boolean;
  /** Element sits inside a cookie/consent banner container. */
  inConsentBanner?: boolean;
};
