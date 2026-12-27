import type { CaptureSetCookieFlag, SecurityObservation } from "../../../packages/contracts/src/scan";
import { truncateSecurityHeaderValue } from "../../../packages/qa/src/security-header-limits";

export function headerMapFrom(raw: Array<{ name: string; value: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const header of raw.slice(0, 40)) {
    const key = header.name.toLowerCase();
    const value = truncateSecurityHeaderValue(header.value);
    if (!out[key]) out[key] = value;
    else out[key] = truncateSecurityHeaderValue(`${out[key]}, ${value}`);
  }
  return out;
}

export function mergeCookieFlags(...groups: CaptureSetCookieFlag[][]): CaptureSetCookieFlag[] {
  const byName = new Map<string, CaptureSetCookieFlag>();
  for (const list of groups) {
    for (const cookie of list) {
      const previous = byName.get(cookie.name);
      if (!previous) {
        byName.set(cookie.name, cookie);
        continue;
      }
      byName.set(cookie.name, {
        name: cookie.name,
        secure: previous.secure || cookie.secure,
        httpOnly: previous.httpOnly || cookie.httpOnly,
        sameSite: previous.sameSite ?? cookie.sameSite,
      });
    }
  }
  return [...byName.values()].slice(0, 25);
}

export function flagsFromPlaywrightCookies(
  cookies: Array<{ name: string; secure: boolean; httpOnly: boolean; sameSite: "Strict" | "Lax" | "None" }>,
): CaptureSetCookieFlag[] {
  return cookies.slice(0, 25).map((cookie) => ({
    name: cookie.name.slice(0, 80),
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
  }));
}

export function parseSetCookieFlags(setCookieHeaders: string[]): CaptureSetCookieFlag[] {
  const cookies: CaptureSetCookieFlag[] = [];
  for (const raw of setCookieHeaders.slice(0, 20)) {
    const segments = raw.split(";").map((part) => part.trim());
    const pair = segments[0] ?? "";
    const name = pair.split("=")[0]?.trim() ?? "";
    if (!name) continue;
    const lower = raw.toLowerCase();
    let sameSite: CaptureSetCookieFlag["sameSite"] = null;
    if (/samesite=strict/i.test(raw)) sameSite = "Strict";
    else if (/samesite=lax/i.test(raw)) sameSite = "Lax";
    else if (/samesite=none/i.test(raw)) sameSite = "None";
    cookies.push({
      name: name.slice(0, 80),
      secure: /\bsecure\b/i.test(lower),
      httpOnly: /\bhttponly\b/i.test(lower),
      sameSite,
    });
  }
  return cookies;
}

/** Lightweight runner-side checks; deeper analysis runs in lane jobs later. */
export function securityObservationsFrom(input: {
  isHttps: boolean;
  responseHeaders: Record<string, string>;
  setCookies: CaptureSetCookieFlag[];
  mixedContentUrls: string[];
}): SecurityObservation[] {
  const observations: SecurityObservation[] = [];
  const present = new Set(Object.keys(input.responseHeaders));
  const recommended = input.isHttps
    ? ["content-security-policy", "x-content-type-options", "referrer-policy", "strict-transport-security"]
    : ["content-security-policy", "x-content-type-options", "referrer-policy"];
  for (const header of recommended) {
    if (!present.has(header)) {
      observations.push({ kind: "missing_header", header });
    }
  }
  for (const cookie of input.setCookies) {
    const weak: string[] = [];
    if (input.isHttps && !cookie.secure) weak.push("Secure");
    if (!cookie.httpOnly) weak.push("HttpOnly");
    if (!cookie.sameSite) weak.push("SameSite");
    if (weak.length > 0) {
      observations.push({ kind: "insecure_cookie", name: cookie.name, flags: weak });
    }
  }
  for (const url of input.mixedContentUrls.slice(0, 15)) {
    observations.push({ kind: "mixed_content", url: url.slice(0, 400) });
  }
  return observations;
}

export function collectMixedContentUrl(pageUrl: string, requestUrl: string): string | null {
  try {
    if (!pageUrl.startsWith("https:")) return null;
    const target = new URL(requestUrl, pageUrl);
    if (target.protocol === "http:") return target.toString();
  } catch {
    return null;
  }
  return null;
}