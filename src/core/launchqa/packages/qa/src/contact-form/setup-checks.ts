import {
  detectEmbeddedFormIframe,
  extractMailtoAddresses,
  findMixedContentUrls,
  pageHasNoindex,
} from "./html-parse";
import type { InspectedForm, InspectedFormField } from "./types";

export type SetupFindingSeverity = "problem" | "warning" | "info" | "passed";

export type SetupFinding = {
  id: string;
  severity: SetupFindingSeverity;
  title: string;
  explanation: string;
  fix: string;
  evidence: string | null;
};

export type SetupSummary = "ok" | "warnings" | "problems";

function fieldBlob(field: InspectedFormField): string {
  return `${field.name} ${field.label} ${field.type}`.toLowerCase();
}

function visibleFields(form: InspectedForm): InspectedFormField[] {
  return form.fields.filter((f) => !f.hidden && !f.honeypot);
}

function hasNameField(form: InspectedForm): boolean {
  return visibleFields(form).some((f) => {
    const blob = fieldBlob(f);
    return (
      f.type !== "email" &&
      f.type !== "textarea" &&
      (blob.includes("name") || blob.includes("your name") || f.name.toLowerCase() === "name")
    );
  });
}

function hasEmailField(form: InspectedForm): { present: boolean; typed: boolean; field?: InspectedFormField } {
  const fields = visibleFields(form);
  const email = fields.find(
    (f) => f.type === "email" || fieldBlob(f).includes("email") || f.name.toLowerCase().includes("email"),
  );
  if (!email) return { present: false, typed: false };
  return { present: true, typed: email.type === "email", field: email };
}

function hasMessageField(form: InspectedForm): boolean {
  return visibleFields(form).some(
    (f) => f.type === "textarea" || fieldBlob(f).includes("message") || fieldBlob(f).includes("comment"),
  );
}

function unlabeledFields(form: InspectedForm): InspectedFormField[] {
  return visibleFields(form).filter((f) => f.label.trim().length < 2);
}

export function registrableHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("www.")) return host.slice(4);
  return host;
}

export function isRiskyActionHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "127.0.0.1" || host.startsWith("127.")) return true;
  const labels = ["staging.", "dev.", "test."];
  if (labels.some((prefix) => host.startsWith(prefix) || host.includes(`.${prefix.slice(0, -1)}.`))) return true;
  if (host.includes("staging")) return true;
  if (host.endsWith(".vercel.app")) return true;
  if (/--.+\.netlify\.app$/i.test(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  return false;
}

export function resolveFormAction(action: string, pageUrl: string): string | null {
  const trimmed = action.trim();
  if (!trimmed) return pageUrl;
  if (trimmed.toLowerCase().startsWith("mailto:") || trimmed.toLowerCase().startsWith("javascript:")) {
    return trimmed;
  }
  try {
    return new URL(trimmed, pageUrl).toString();
  } catch {
    return null;
  }
}

function submitKind(form: InspectedForm): "submit" | "button-only" | "none" {
  if (form.submitControl) return form.submitControl;
  if (form.submitLabel.trim()) return "submit";
  return "none";
}

function responseHeaderNoindex(headers: Record<string, string | string[] | undefined> | undefined): boolean {
  if (!headers) return false;
  const raw = headers["x-robots-tag"];
  const value = Array.isArray(raw) ? raw.join(",") : raw;
  return typeof value === "string" && /noindex/i.test(value);
}

export function analyzeContactFormSetup(input: {
  pageFinalUrl: string;
  pageStatus: number;
  pageHtml: string;
  pageHttps: boolean;
  responseHeaders?: Record<string, string | string[] | undefined>;
  form: InspectedForm | null;
  robotsDisallowsPath?: boolean | null;
  embeddedProvider?: string | null;
}): { summary: SetupSummary; findings: SetupFinding[] } {
  const findings: SetupFinding[] = [];
  const mixed = input.pageHttps ? findMixedContentUrls(input.pageHtml) : [];

  if (input.pageStatus === 200) {
    findings.push({
      id: "page_status",
      severity: "passed",
      title: "Page loads",
      explanation: "The page returned HTTP 200 after redirects.",
      fix: "No change needed while visitors see the same response.",
      evidence: "HTTP 200",
    });
  } else {
    findings.push({
      id: "page_status",
      severity: "problem",
      title: "Page did not return HTTP 200",
      explanation: "If visitors cannot load the contact page reliably, the form never gets a chance to work.",
      fix: "Fix the server or routing error so the contact page returns 200.",
      evidence: `HTTP ${input.pageStatus}`,
    });
  }

  if (input.pageHttps) {
    findings.push({
      id: "page_https",
      severity: "passed",
      title: "Page is served over HTTPS",
      explanation: "The checked URL uses HTTPS.",
      fix: "Keep TLS enabled on the live contact page.",
      evidence: input.pageFinalUrl,
    });
  } else {
    findings.push({
      id: "page_https",
      severity: "warning",
      title: "This page isn't served over HTTPS",
      explanation: 'Visitors see "Not secure", and browsers treat the page as insecure.',
      fix: "Serve the site over HTTPS and redirect HTTP to HTTPS.",
      evidence: input.pageFinalUrl,
    });
  }

  if (mixed.length > 0) {
    findings.push({
      id: "mixed_content",
      severity: "warning",
      title: "Some resources on this page load over HTTP",
      explanation: "Browsers may block insecure scripts or frames, and a blocked script can stop a form from working.",
      fix: "Change those URLs to https or to relative paths.",
      evidence: mixed.slice(0, 5).join(", "),
    });
  }

  const noindex = pageHasNoindex(input.pageHtml) || responseHeaderNoindex(input.responseHeaders);
  if (noindex) {
    findings.push({
      id: "page_noindex",
      severity: "info",
      title: "This page is set to noindex",
      explanation: "It doesn't affect the form, but it's worth knowing before launch.",
      fix: "Remove noindex if the page should appear in search.",
      evidence: "robots noindex",
    });
  }

  if (input.robotsDisallowsPath === true) {
    findings.push({
      id: "robots_disallow",
      severity: "info",
      title: "robots.txt blocks this page",
      explanation: "It doesn't affect the form.",
      fix: "Allow the page if it should be crawled.",
      evidence: "User-agent: * Disallow",
    });
  }

  if (!input.form) {
    if (input.embeddedProvider) {
      findings.push({
        id: "embedded_form",
        severity: "warning",
        title: "Embedded form found, can't read its fields",
        explanation: `This page embeds a ${input.embeddedProvider} form in a frame. This check reads HTML forms in the page source, not fields inside the frame.`,
        fix: "Test the live form manually, or paste the exact page URL if the provider exposes a native HTML form.",
        evidence: input.embeddedProvider,
      });
    } else {
      const mailtos = extractMailtoAddresses(input.pageHtml);
      if (mailtos.length > 0) {
        findings.push({
          id: "mailto_only",
          severity: "info",
          title: "No contact form on this page",
          explanation: `No contact form on this page. It lists email addresses instead: ${mailtos.join(", ")}.`,
          fix: "If you intended a web form, add one on this page or link visitors to the page that has it.",
          evidence: mailtos.join(", "),
        });
        return { summary: "ok", findings };
      }
    }
    const summary: SetupSummary = findings.some((f) => f.severity === "problem")
      ? "problems"
      : findings.some((f) => f.severity === "warning")
        ? "warnings"
        : "ok";
    return { summary, findings };
  }

  const form = input.form;
  const actionResolved = resolveFormAction(form.action, input.pageFinalUrl);
  const pageHost = registrableHost(new URL(input.pageFinalUrl).hostname);

  if (!actionResolved) {
    findings.push({
      id: "action_invalid",
      severity: "problem",
      title: "Your form sends to a staging or local address",
      explanation: "The action URL is not valid.",
      fix: "Change the form's action to the live endpoint on your production domain, then submit a test on the live site.",
      evidence: form.action || "(empty)",
    });
  } else if (actionResolved.toLowerCase().startsWith("javascript:")) {
    findings.push({
      id: "action_javascript",
      severity: "problem",
      title: "Your form's action is a JavaScript link",
      explanation: "A javascript: action depends on scripts running correctly. If they fail, the form goes nowhere.",
      fix: "Point the action at your real form handler and let the submit event handle extras.",
      evidence: actionResolved,
    });
  } else if (actionResolved.toLowerCase().startsWith("mailto:")) {
    findings.push({
      id: "action_mailto",
      severity: "info",
      title: "Your form opens the visitor's email app",
      explanation: "A mailto form only works if the visitor has an email app set up. Many don't, so those messages are quietly lost.",
      fix: "Send the form to a server endpoint or form service that emails you.",
      evidence: actionResolved,
    });
  } else {
    try {
      const actionUrl = new URL(actionResolved);
      if (isRiskyActionHost(actionUrl.hostname)) {
        findings.push({
          id: "action_staging",
          severity: "problem",
          title: "Your form sends to a staging or local address",
          explanation:
            "If the form posts to localhost, a staging host or a preview URL, real visitors' messages never reach your live handler. This often happens when a staging site gets copied to production.",
          fix: "Change the form's action to the live endpoint on your production domain, then submit a test on the live site.",
          evidence: actionResolved,
        });
      } else if (!form.action.trim()) {
        findings.push({
          id: "action_empty",
          severity: "info",
          title: "Form action is empty",
          explanation: "An empty action submits back to this same URL, which is fine when this page handles the POST.",
          fix: "Confirm the server on this URL processes the POST.",
          evidence: input.pageFinalUrl,
        });
      } else {
        findings.push({
          id: "action_ok",
          severity: "passed",
          title: "Form action URL looks reasonable",
          explanation: "The action points at a public host on this check.",
          fix: "If mail still does not arrive, confirm that endpoint on the server side.",
          evidence: actionResolved,
        });
      }

      const actionHost = registrableHost(actionUrl.hostname);
      if (actionHost !== pageHost && !actionResolved.toLowerCase().startsWith("mailto:")) {
        findings.push({
          id: "action_third_party",
          severity: "info",
          title: "Form posts to a third-party service",
          explanation: "Many contact forms post to a form SaaS or CRM. That can be fine, but delivery depends on that service.",
          fix: "Confirm the integration is configured for production, not a test account.",
          evidence: actionResolved,
        });
      }

      if (input.pageHttps && actionUrl.protocol === "http:") {
        findings.push({
          id: "action_insecure",
          severity: "problem",
          title: "Your form posts over plain HTTP",
          explanation:
            "Browsers can block or warn on insecure form submissions from a secure page, and the data travels unencrypted.",
          fix: "Use an https:// action.",
          evidence: actionResolved,
        });
      }
    } catch {
      findings.push({
        id: "action_invalid",
        severity: "problem",
        title: "Your form sends to a staging or local address",
        explanation: "The action attribute does not resolve to a usable URL.",
        fix: "Change the form's action to the live endpoint on your production domain.",
        evidence: form.action || "(empty)",
      });
    }
  }

  const method = (form.method || "get").toLowerCase();
  if (method === "get") {
    findings.push({
      id: "method_get",
      severity: "warning",
      title: "Your form uses GET",
      explanation:
        "With GET, the visitor's name, email and message end up in the URL, and some handlers ignore GET submissions.",
      fix: 'Set method="post" on the form.',
      evidence: "method=get",
    });
  } else {
    findings.push({
      id: "method_post",
      severity: "passed",
      title: "Form uses POST",
      explanation: "POST is the usual choice for contact forms.",
      fix: "No change needed if your server accepts POST on the action URL.",
      evidence: `method=${method}`,
    });
  }

  if (!hasNameField(form)) {
    findings.push({
      id: "field_name",
      severity: "warning",
      title: "No obvious name field",
      explanation: "We did not see a text field that looks like a name.",
      fix: "Add a labeled name field so replies are easy to personalize.",
      evidence: null,
    });
  }

  const email = hasEmailField(form);
  if (!email.present) {
    findings.push({
      id: "field_email",
      severity: "problem",
      title: "I couldn't find an email field",
      explanation: "Without the visitor's email, you can't reply, and some handlers reject the submission.",
      fix: 'Add an email field with type="email".',
      evidence: null,
    });
  } else if (!email.typed) {
    findings.push({
      id: "field_email_type",
      severity: "warning",
      title: "Your email field isn't set to type=\"email\"",
      explanation: "type=\"email\" gives visitors basic validation and the right keyboard on phones.",
      fix: 'Change the input to type="email".',
      evidence: null,
    });
  }

  if (email.field?.required) {
    findings.push({
      id: "required_email",
      severity: "info",
      title: "Email field is required",
      explanation: "Visitors must fill in email before the browser will submit.",
      fix: "No change needed unless you want the field optional.",
      evidence: null,
    });
  }

  if (!hasMessageField(form)) {
    findings.push({
      id: "field_message",
      severity: "warning",
      title: "I couldn't find a message field",
      explanation:
        "If there's no message box, this may not be the contact form, or visitors can't tell you what they need.",
      fix: "Add a textarea for the message, or check the right page.",
      evidence: null,
    });
  } else {
    const messageField = visibleFields(form).find((f) => f.type === "textarea" || fieldBlob(f).includes("message"));
    if (messageField?.required) {
      findings.push({
        id: "required_message",
        severity: "info",
        title: "Message field is required",
        explanation: "Visitors must enter a message before submit.",
        fix: "No change needed unless you want the field optional.",
        evidence: null,
      });
    }
  }

  const submit = submitKind(form);
  if (submit === "none") {
    findings.push({
      id: "submit_missing",
      severity: "problem",
      title: "I couldn't find a submit button",
      explanation: "Without a submit control, visitors may not be able to send the form, especially with the keyboard.",
      fix: 'Add a <button type="submit"> or <input type="submit">.',
      evidence: null,
    });
  } else if (submit === "button-only") {
    findings.push({
      id: "submit_button_js",
      severity: "info",
      title: "Form may rely on JavaScript to submit",
      explanation: 'The only button found uses type="button", so scripts may send the form instead of native submit.',
      fix: "Test a normal click and keyboard submit on the live site.",
      evidence: null,
    });
  } else {
    findings.push({
      id: "submit_ok",
      severity: "passed",
      title: "Submit control found",
      explanation: "A submit button or input is present in the HTML.",
      fix: "No change needed.",
      evidence: form.submitLabel || "submit",
    });
  }

  const unlabeled = unlabeledFields(form);
  if (unlabeled.length > 0) {
    findings.push({
      id: "labels_missing",
      severity: "warning",
      title: "Some fields have no label",
      explanation: "Placeholders disappear when people type, and screen readers may not announce the field.",
      fix: 'Add a <label> linked with for, or an aria-label.',
      evidence: unlabeled.map((f) => f.name || f.type).join(", "),
    });
  }

  const honeypot = form.fields.some((f) => f.honeypot);
  if (form.hasCaptcha) {
    const kind = form.captchaKind ?? "captcha";
    findings.push({
      id: "spam_captcha",
      severity: "info",
      title: `Spam protection: found (${kind})`,
      explanation: "CAPTCHAs and honeypots cut spam, but a misconfigured one can also swallow real messages.",
      fix: "If you use one, test a normal submission on the live domain and confirm it arrives.",
      evidence: kind,
    });
  } else if (honeypot) {
    findings.push({
      id: "spam_honeypot",
      severity: "info",
      title: "Spam protection: found (honeypot)",
      explanation: "CAPTCHAs and honeypots cut spam, but a misconfigured one can also swallow real messages.",
      fix: "If you use one, test a normal submission on the live domain and confirm it arrives.",
      evidence: null,
    });
  } else {
    findings.push({
      id: "spam_none",
      severity: "info",
      title: "Spam protection: not found",
      explanation: "CAPTCHAs and honeypots cut spam, but a misconfigured one can also swallow real messages.",
      fix: "Add spam protection if you see bot submissions, then test a real submission.",
      evidence: null,
    });
  }

  const summary: SetupSummary = findings.some((f) => f.severity === "problem")
    ? "problems"
    : findings.some((f) => f.severity === "warning")
      ? "warnings"
      : "ok";

  return { summary, findings };
}

export function formMissingSetupFinding(severity: SetupFindingSeverity = "problem"): SetupFinding {
  return {
    id: "form_missing",
    severity,
    title: "No contact form found in the HTML",
    explanation:
      "Some forms are added by JavaScript after the page opens, or sit inside an embedded frame from a form service. This check reads the HTML the server returns.",
    fix: "Try the exact URL of the page with the form, or run a manual send test in the browser.",
    evidence: null,
  };
}

export { detectEmbeddedFormIframe };