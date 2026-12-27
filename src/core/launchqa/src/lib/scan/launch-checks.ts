import type { NetworkMode } from "../../../packages/contracts/src/index";
import { fetchPublic } from "../../../packages/policy/src/public-fetch";
import type { Resolver } from "../../../packages/policy/src/network";
import {
  launchSiteProblems,
  type HttpRedirectCheck,
  type LaunchBasicsSnapshot,
} from "../../../packages/qa/src/launch-basics";

function bareHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

export function hostsEquivalent(left: string, right: string): boolean {
  try {
    return bareHostname(new URL(left).hostname) === bareHostname(new URL(right).hostname);
  } catch {
    return bareHostname(left) === bareHostname(right);
  }
}

export function httpHttpsOrigins(hostname: string): string[] {
  const bare = bareHostname(hostname);
  const variants = new Set<string>();
  for (const host of [hostname, bare, `www.${bare}`]) {
    variants.add(`https://${host}`);
    variants.add(`http://${host}`);
  }
  return [...variants];
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function checkHttpRedirectsToHttps(input: {
  hostname: string;
  resolver: Resolver;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<HttpRedirectCheck> {
  if (input.signal?.aborted) {
    return { status: "not_checked", reason: "The scan was cancelled." };
  }
  const bare = bareHostname(input.hostname);
  const startUrl = `http://${bare}/`;
  const allowedOrigins = httpHttpsOrigins(input.hostname);
  let current = startUrl;
  for (let hop = 0; hop < 2; hop += 1) {
    if (input.signal?.aborted) {
      return { status: "not_checked", reason: "The scan was cancelled." };
    }
    const response = await fetchPublic({
      url: current,
      mode: "public-internet",
      allowedOrigins,
      resolver: input.resolver,
      followRedirects: false,
      headersOnly: true,
      redirectLimit: 0,
      timeoutMs: input.timeoutMs ?? 8_000,
      maxBytes: 1024,
    });
    if (!response.ok) {
      if (response.code === "timeout" || response.code === "unreachable") {
        return { status: "not_checked", reason: "Port 80 did not respond in time." };
      }
      return { status: "not_checked", reason: response.message };
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.location;
      if (!location) return { status: "fail" };
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return { status: "fail" };
      }
      if (!hostsEquivalent(next.toString(), startUrl)) {
        return { status: "fail" };
      }
      if (next.protocol === "https:") {
        return { status: "pass" };
      }
      if (next.protocol !== "http:") {
        return { status: "fail" };
      }
      current = next.toString();
      continue;
    }
    if (response.status >= 200 && response.status < 400) {
      return { status: "fail" };
    }
    return { status: "not_checked", reason: `HTTP responded with status ${response.status}.` };
  }
  return { status: "fail" };
}

export async function runLaunchBasicsSiteChecks(input: {
  origin: string;
  hostname: string;
  robotsText: string;
  tlsValidTo: string | null;
  mode: NetworkMode;
  resolver: Resolver;
  signal?: AbortSignal;
}): Promise<LaunchBasicsSnapshot> {
  const httpRedirect = await checkHttpRedirectsToHttps({
    hostname: input.hostname,
    resolver: input.resolver,
    signal: input.signal,
  });
  return launchSiteProblems({
    origin: input.origin,
    robotsText: input.robotsText,
    tlsValidTo: input.tlsValidTo,
    httpRedirect,
  });
}

export function launchProblemToScanKind<T extends { fingerprint: string }>(
  problem: T,
): T & { kind: "launch" } {
  return { ...problem, kind: "launch" };
}