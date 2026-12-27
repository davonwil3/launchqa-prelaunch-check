import { parse as parseDomain } from "tldts";
import { expandIPv4, isLoopbackHostname } from "../../policy/src/network";

export type PreviewHostClass = "local" | "preview" | "staging-name" | "public";

const LOCAL_SUFFIXES = [".localhost", ".local", ".test", ".example", ".invalid", ".internal", ".lan"];

const PREVIEW_SUFFIXES = [
  ".vercel.app",
  ".netlify.app",
  ".pages.dev",
  ".herokuapp.com",
  ".onrender.com",
  ".fly.dev",
  ".railway.app",
  ".web.app",
  ".firebaseapp.com",
  ".azurestaticapps.net",
  ".webflow.io",
  ".framer.app",
  ".github.io",
  ".ngrok.io",
  ".ngrok-free.app",
  ".trycloudflare.com",
  ".wpengine.com",
  ".kinsta.cloud",
  ".lovable.app",
  ".replit.app",
];

const STAGING_PREFIXES = ["staging", "stage", "stg", "dev", "develop", "test", "qa", "uat", "preview", "sandbox"];

export function normalizeHostname(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

function matchesSuffix(host: string, suffix: string): boolean {
  return host === suffix.slice(1) || host.endsWith(suffix);
}

export function isStagingNameHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  const parsed = parseDomain(host, { allowPrivateDomains: true });
  if (!parsed.domain) return false;
  const subdomain = parsed.subdomain;
  if (!subdomain) return false;
  const labels = subdomain.split(".");
  const first = labels[0] ?? "";
  return STAGING_PREFIXES.some((prefix) => first === prefix || first.startsWith(prefix));
}

export function hostLooksLikePreviewOrStaging(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    isLoopbackHostname(host) ||
    !host.includes(".")
  ) {
    return true;
  }
  for (const suffix of LOCAL_SUFFIXES) {
    if (matchesSuffix(host, suffix)) return true;
  }
  const literal = expandIPv4(host);
  if (literal) {
    if (
      literal.startsWith("127.") ||
      literal.startsWith("10.") ||
      literal.startsWith("192.168.") ||
      literal.match(/^172\.(1[6-9]|2\d|3[01])\./) ||
      literal.startsWith("169.254.")
    ) {
      return true;
    }
  }
  for (const suffix of PREVIEW_SUFFIXES) {
    if (matchesSuffix(host, suffix)) return true;
  }
  return isStagingNameHost(host);
}

export function isSameSiteHost(hostA: string, hostB: string): boolean {
  const a = normalizeHostname(hostA);
  const b = normalizeHostname(hostB);
  const stripWww = (h: string) => (h.startsWith("www.") ? h.slice(4) : h);
  const baseA = stripWww(a);
  const baseB = stripWww(b);
  if (baseA === baseB) return true;
  return baseA.endsWith(`.${baseB}`) || baseB.endsWith(`.${baseA}`);
}