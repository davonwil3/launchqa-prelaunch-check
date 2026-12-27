import type { ContactFormPageInput, InspectedForm, InspectedFormField } from "./types";

function decodeEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function attr(tag: string, name: string): string {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = tag.match(re);
  if (!match) return "";
  return (match[1] ?? match[2] ?? match[3] ?? "").trim();
}

function hasAttr(tag: string, name: string): boolean {
  return new RegExp(`\\s${name}(?:\\s*=|\\s|>|/)`, "i").test(tag);
}

function honeypotName(name: string, label: string): boolean {
  const blob = `${name} ${label}`.toLowerCase();
  return (
    blob.includes("honeypot") ||
    blob.includes("hp_") ||
    blob.includes("hp-") ||
    blob.includes("bot-field") ||
    blob.includes("leave-empty") ||
    blob.includes("mwhp") ||
    blob.includes("ak_hp") ||
    blob.includes("gotcha") ||
    blob === "website" ||
    blob === "url" ||
    blob === "company"
  );
}

function captchaOnHtml(html: string): { has: boolean; kind: string | null } {
  const lower = html.toLowerCase();
  if (lower.includes("g-recaptcha") || lower.includes("google.com/recaptcha")) {
    return { has: true, kind: "recaptcha" };
  }
  if (lower.includes("hcaptcha.com") || lower.includes("h-captcha")) {
    return { has: true, kind: "hcaptcha" };
  }
  if (lower.includes("challenges.cloudflare.com/turnstile") || lower.includes("cf-turnstile")) {
    return { has: true, kind: "turnstile" };
  }
  return { has: false, kind: null };
}

function extractTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripTags(match[1] ?? "").slice(0, 180) : "";
}

function extractHeading(html: string): string {
  const match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (match) return stripTags(match[1] ?? "").slice(0, 160);
  const h2 = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  return h2 ? stripTags(h2[1] ?? "").slice(0, 160) : "";
}

export function extractPageLinks(html: string): Array<{ href: string; text: string }> {
  const links: Array<{ href: string; text: string }> = [];
  const re = /<a\s+([^>]*?)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) && links.length < 80) {
    const attrs = match[1] ?? "";
    const href = attr(`<a ${attrs}>`, "href");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) continue;
    const text = stripTags(match[2] ?? "").slice(0, 120);
    links.push({ href, text });
  }
  return links;
}

function labelForForm(formHtml: string, fieldTag: string, fieldId: string): string {
  if (fieldId) {
    const forRe = new RegExp(
      `<label[^>]*\\sfor\\s*=\\s*["']${fieldId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>([\\s\\S]*?)<\\/label>`,
      "i",
    );
    const match = formHtml.match(forRe);
    if (match) return stripTags(match[1] ?? "").slice(0, 160);
  }
  const wrapped = fieldTag.match(/<label[^>]*>([\s\S]*?)<\/label>/i);
  if (wrapped) return stripTags(wrapped[1] ?? "").slice(0, 160);
  const aria = attr(fieldTag, "aria-label");
  if (aria) return aria.slice(0, 160);
  const placeholder = attr(fieldTag, "placeholder");
  if (placeholder) return placeholder.slice(0, 160);
  const name = attr(fieldTag, "name");
  return name.slice(0, 160);
}

function parseFormFragment(formHtml: string, formIndex: number, pageHtml: string): InspectedForm {
  const openMatch = formHtml.match(/^<form\b([^>]*)>/i);
  const openAttrs = openMatch ? openMatch[1] ?? "" : "";
  const action = attr(`<form ${openAttrs}>`, "action");
  const method = (attr(`<form ${openAttrs}>`, "method") || "get").toLowerCase();
  const inner = formHtml.replace(/^<form\b[^>]*>/i, "").replace(/<\/form>\s*$/i, "");

  const fields: InspectedFormField[] = [];
  const fieldRe = /<(input|textarea|select)\b([^>]*)>/gi;
  let fieldMatch: RegExpExecArray | null;
  while ((fieldMatch = fieldRe.exec(inner)) && fields.length < 30) {
    const tag = fieldMatch[1]!.toLowerCase();
    const attrs = fieldMatch[2] ?? "";
    const fullTag = `<${tag} ${attrs}>`;
    const type = (attr(fullTag, "type") || tag).toLowerCase();
    if (type === "submit" || type === "button" || type === "image") continue;
    const name = attr(fullTag, "name").slice(0, 120);
    const id = attr(fullTag, "id");
    const label = labelForForm(inner, fullTag, id);
    const hidden =
      type === "hidden" ||
      hasAttr(fullTag, "hidden") ||
      attr(fullTag, "aria-hidden").toLowerCase() === "true" ||
      attr(fullTag, "tabindex") === "-1";
    fields.push({
      name,
      type: type.slice(0, 40),
      required: hasAttr(fullTag, "required") || attr(fullTag, "aria-required").toLowerCase() === "true",
      hidden,
      honeypot: honeypotName(name, label) || (hidden && !name),
      label,
    });
  }

  let submitLabel = "";
  let submitControl: InspectedForm["submitControl"] = "none";
  const submitRe = /<(?:button|input)\b([^>]*)>/gi;
  let submitMatch: RegExpExecArray | null;
  while ((submitMatch = submitRe.exec(inner))) {
    const attrs = submitMatch[1] ?? "";
    const full = `<x ${attrs}>`;
    const type = attr(full, "type").toLowerCase();
    const isButton = submitMatch[0]!.startsWith("<button");
    if (type === "submit" || type === "image" || (isButton && !type)) {
      submitControl = "submit";
      submitLabel = attr(full, "value") || stripTags(submitMatch[0] ?? "").slice(0, 80);
      if (!submitLabel && isButton) {
        const body = inner.match(
          new RegExp(submitMatch[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([\\s\\S]*?)</button>", "i"),
        );
        submitLabel = body ? stripTags(body[1] ?? "") : "Submit";
      }
      break;
    }
    if (isButton && type === "button" && submitControl === "none") {
      submitControl = "button-only";
    }
  }

  const pageCaptcha = captchaOnHtml(pageHtml);
  const formCaptcha = captchaOnHtml(formHtml);
  const hasCaptcha = pageCaptcha.has || formCaptcha.has;
  const captchaKind = formCaptcha.kind ?? pageCaptcha.kind;

  return {
    formIndex,
    action,
    method,
    fields,
    submitLabel,
    submitControl,
    headingText: extractHeading(pageHtml),
    hasCaptcha,
    captchaKind,
  };
}

export function parseFormsFromHtml(html: string): InspectedForm[] {
  const forms: InspectedForm[] = [];
  const re = /<form\b[\s\S]*?<\/form>/gi;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = re.exec(html)) && forms.length < 15) {
    forms.push(parseFormFragment(match[0] ?? "", index, html));
    index += 1;
  }
  return forms;
}

export function parseContactPageHtml(input: { url: string; html: string }): ContactFormPageInput {
  return {
    url: input.url,
    title: extractTitle(input.html),
    links: extractPageLinks(input.html),
    forms: parseFormsFromHtml(input.html),
  };
}

const EMBED_IFRAME = [
  { pattern: /hsforms\.com|hubspot/i, name: "HubSpot" },
  { pattern: /typeform\.com/i, name: "Typeform" },
  { pattern: /jotform/i, name: "Jotform" },
  { pattern: /docs\.google\.com\/forms/i, name: "Google Forms" },
  { pattern: /formstack/i, name: "Formstack" },
  { pattern: /wufoo/i, name: "Wufoo" },
  { pattern: /cognitoforms/i, name: "Cognito Forms" },
  { pattern: /tally\.so/i, name: "Tally" },
] as const;

export function detectEmbeddedFormIframe(html: string): string | null {
  const re = /<iframe\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? "";
    const src = attr(`<iframe ${attrs}>`, "src").toLowerCase();
  const blob = `${src} ${attrs}`.toLowerCase();
    for (const entry of EMBED_IFRAME) {
      if (entry.pattern.test(blob)) return entry.name;
    }
  }
  return null;
}

export function findMixedContentUrls(html: string): string[] {
  const urls: string[] = [];
  const patterns = [
    /<script\b[^>]*\ssrc\s*=\s*["'](http:\/\/[^"']+)["']/gi,
    /<link\b[^>]*\srel\s*=\s*["']stylesheet["'][^>]*\shref\s*=\s*["'](http:\/\/[^"']+)["']/gi,
    /<link\b[^>]*\shref\s*=\s*["'](http:\/\/[^"']+)["'][^>]*\srel\s*=\s*["']stylesheet["']/gi,
    /<iframe\b[^>]*\ssrc\s*=\s*["'](http:\/\/[^"']+)["']/gi,
    /<img\b[^>]*\ssrc\s*=\s*["'](http:\/\/[^"']+)["']/gi,
    /<form\b[^>]*\saction\s*=\s*["'](http:\/\/[^"']+)["']/gi,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(html)) && urls.length < 20) {
      urls.push(match[1]!);
    }
  }
  return [...new Set(urls)];
}

export function extractMailtoAddresses(html: string): string[] {
  const out: string[] = [];
  const re = /href\s*=\s*["']mailto:([^"'?#\s]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) && out.length < 12) {
    const addr = decodeEntities(match[1] ?? "").trim().toLowerCase();
    if (addr && !out.includes(addr)) out.push(addr);
  }
  return out;
}

export function pageHasNoindex(html: string): boolean {
  const re = /<meta\s+([^>]*?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? "";
    const full = `<meta ${attrs}>`;
    const name = attr(full, "name").toLowerCase();
    const content = attr(full, "content").toLowerCase();
    if (name === "robots" && content.includes("noindex")) return true;
  }
  return false;
}