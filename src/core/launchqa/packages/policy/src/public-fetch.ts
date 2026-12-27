import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import {
  assertResolvedAddresses,
  classifyAddress,
  evaluateUrl,
  isLoopbackAddress,
  pinnedAddressLookup,
  type FetchPolicyMode,
  type Resolver,
} from "./network";
import { samePublicScanSite } from "./scan-site-origin";
import { defaultResolver } from "./verify";

export const SCAN_USER_AGENT = "LaunchQA-scan";

type PinnedResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  peerCertificate?: TlsPeerCertificate;
};

export type TlsPeerCertificate = {
  validTo: string;
};

export type PublicFetchResult =
  | {
      ok: true;
      status: number;
      finalUrl: string;
      contentType: string | null;
      body: string;
      headers: http.IncomingHttpHeaders;
      peerCertificate?: TlsPeerCertificate;
    }
  | { ok: false; code: string; message: string };

function pickAddress(addresses: string[], mode: FetchPolicyMode): string | null {
  for (const address of addresses) {
    if (mode === "dev-fixture") {
      if (isLoopbackAddress(address)) return address;
      continue;
    }
    if (classifyAddress(address).ok) return address;
  }
  return null;
}

function requestPinned(
  url: URL,
  address: string,
  timeoutMs: number,
  maxBytes: number,
  headersOnly: boolean,
  userAgent: string,
  captureTlsPeer: boolean,
  extraHeaders: Record<string, string>,
): Promise<PinnedResponse & { peerCertificate?: TlsPeerCertificate }> {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    let peerCertificate: TlsPeerCertificate | undefined;
    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        servername: url.hostname,
        timeout: timeoutMs,
        lookup: pinnedAddressLookup(address),
        headers: {
          host: url.host,
          accept: "text/html,application/xml,text/plain,*/*;q=0.1",
          "accept-encoding": "identity",
          "user-agent": userAgent,
          ...extraHeaders,
        },
      },
      (response) => {
        if (captureTlsPeer) {
          const socket = response.socket;
          if (socket instanceof tls.TLSSocket) {
            const cert = socket.getPeerCertificate();
            if (cert?.valid_to) peerCertificate = { validTo: cert.valid_to };
          }
        }
        const finish = (body: Buffer) => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
            ...(peerCertificate ? { peerCertificate } : {}),
          });
        };
        if (headersOnly) {
          response.destroy();
          finish(Buffer.alloc(0));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            request.destroy(new Error("response_too_large"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          finish(Buffer.concat(chunks));
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end();
  });
}

/**
 * One GET, pinned to a resolved public address, with every redirect checked again.
 * Same controls as ownership verification. This path never sends a body.
 */
export async function fetchPublic(input: {
  url: string;
  mode: FetchPolicyMode;
  allowedOrigins?: string[];
  resolver?: Resolver;
  timeoutMs?: number;
  maxBytes?: number;
  redirectLimit?: number;
  /** When false, return the first 3xx without following (body may be empty). Default true. */
  followRedirects?: boolean;
  headersOnly?: boolean;
  sameOriginAs?: string;
  userAgent?: string;
  /** When true on https URLs, return peer certificate expiry from the TLS connection. */
  captureTlsPeer?: boolean;
  extraHeaders?: Record<string, string>;
}): Promise<PublicFetchResult> {
  const resolver = input.resolver ?? defaultResolver;
  const userAgent = input.userAgent ?? SCAN_USER_AGENT;
  const followRedirects = input.followRedirects !== false;
  const captureTlsPeer = input.captureTlsPeer === true;
  let current = input.url;
  const redirects = input.redirectLimit ?? 3;
  let lastPeerCertificate: TlsPeerCertificate | undefined;
  for (let hop = 0; hop <= redirects; hop += 1) {
    const verdict = evaluateUrl(current, { mode: input.mode, allowedOrigins: input.allowedOrigins });
    if (!verdict.ok) return verdict;
    if (
      input.sameOriginAs &&
      verdict.url.origin !== input.sameOriginAs &&
      !samePublicScanSite(verdict.url.origin, input.sameOriginAs)
    ) {
      return { ok: false, code: "off_origin", message: "Redirect left the site being scanned." };
    }
    const resolved = await assertResolvedAddresses(verdict.url.hostname, input.mode, resolver);
    if (!resolved.ok) return resolved;
    const addresses = await resolver(verdict.url.hostname);
    const address = pickAddress(addresses, input.mode);
    if (!address) {
      return { ok: false, code: "blocked_address", message: "No allowed address for this host." };
    }
    let response: PinnedResponse;
    try {
      response = await requestPinned(
        verdict.url,
        address,
        input.timeoutMs ?? 8_000,
        input.maxBytes ?? 1_000_000,
        input.headersOnly === true,
        userAgent,
        captureTlsPeer && verdict.url.protocol === "https:",
        input.extraHeaders ?? {},
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "response_too_large") {
        return { ok: false, code: "response_too_large", message: "The response was larger than this scan reads." };
      }
      if (message === "timeout") {
        return { ok: false, code: "timeout", message: "The site did not respond in time." };
      }
      return { ok: false, code: "unreachable", message: "The site could not be reached." };
    }
    if (response.peerCertificate) lastPeerCertificate = response.peerCertificate;
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!followRedirects) {
        const contentType =
          typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : null;
        return {
          ok: true,
          status: response.status,
          finalUrl: verdict.url.toString(),
          contentType,
          body: response.body.toString("utf8"),
          headers: response.headers,
          ...(lastPeerCertificate ? { peerCertificate: lastPeerCertificate } : {}),
        };
      }
      const location = response.headers.location;
      if (!location || hop === redirects) {
        return { ok: false, code: "redirect", message: "A redirect on this site was rejected." };
      }
      current = new URL(location, verdict.url).toString();
      continue;
    }
    const contentType = typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : null;
    return {
      ok: true,
      status: response.status,
      finalUrl: verdict.url.toString(),
      contentType,
      body: response.body.toString("utf8"),
      headers: response.headers,
      ...(lastPeerCertificate ? { peerCertificate: lastPeerCertificate } : {}),
    };
  }
  return { ok: false, code: "redirect", message: "A redirect on this site was rejected." };
}
