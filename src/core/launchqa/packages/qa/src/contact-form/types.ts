/** Field metadata collected in the browser before a contact-form check runs. */
export type InspectedFormField = {
  name: string;
  type: string;
  required: boolean;
  hidden: boolean;
  honeypot: boolean;
  label: string;
};

export type SubmitControlKind = "submit" | "button-only" | "none";

export type InspectedForm = {
  formIndex: number;
  action: string;
  method: string;
  fields: InspectedFormField[];
  submitLabel: string;
  submitControl?: SubmitControlKind;
  headingText: string;
  hasCaptcha: boolean;
  captchaKind: string | null;
};

export type ContactFormPageInput = {
  url: string;
  title?: string;
  links?: Array<{ href: string; text: string }>;
  forms: InspectedForm[];
};

export type ContactFormDetection = {
  candidatePageUrls: string[];
  selected: {
    pageUrl: string;
    form: InspectedForm;
  } | null;
  /** Other contact-like forms on other pages or the same page. */
  notChecked: Array<{ pageUrl: string; reason: string }>;
  /** No suitable contact form on any candidate page. */
  noneFound: boolean;
};

export type ContactFormOutcomeKind =
  | "thank_you_only"
  | "needs_fixing"
  | "worth_a_look"
  | "not_tested"
  | "no_form";

export type ContactFormOutcome = {
  kind: ContactFormOutcomeKind;
  label: string;
  notTestedReason?: string;
  pageUrl?: string;
  finalUrl?: string;
  runId: string;
  submitted?: Record<string, string>;
  uncheckedForms?: Array<{ pageUrl: string; reason: string }>;
  screenshots?: { before: string | null; after: string | null };
  formPostStatus?: number | null;
};

export const CONTACT_FORM_DAILY_LIMIT = 3;
export const CONTACT_FORM_TIMEOUT_MS = 60_000;
export const CONTACT_FORM_SUBMIT_WAIT_MS = 15_000;

export const CONTACT_PATH_HINTS = [
  "/contact",
  "/contact-us",
  "/contactus",
  "/get-in-touch",
  "/quote",
  "/enquiry",
  "/inquiry",
] as const;