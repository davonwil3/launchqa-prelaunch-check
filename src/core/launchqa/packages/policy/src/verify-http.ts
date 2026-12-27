import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import dns from "node:dns/promises";
import {
  assertResolvedAddresses,
  classifyAddress,
  evaluateUrl,
  isLoopbackAddress,
  pinnedAddressLookup,
  type Resolver,
  type UrlPolicyInput,
} from "./network";
import type { NetworkMode } from "../../contracts/src/index";
import { resolveHostViaPublicDns } from "./doh-resolver";

export async function defaultResolver(hostname: string): Promise<string[]> {
  if (isIP(hostname) || hostname.startsWith("[")) {
    const bare = hostname.replace(/^\[|\]$/g, "");
    return [bare];
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  const fromLibc = records.map((record) => record.address);
  const publicLibc = fromLibc.filter((address) => classifyAddress(address).ok);
  if (publicLibc.length > 0) return publicLibc;
  const fromDoh = await resolveHostViaPublicDns(hostname);
  if (fromDoh.length > 0) return fromDoh;
  return fromLibc;
}

type PinnedResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
};

export function requestPinned(
  url: URL,
  address: string,
  timeoutMs: number,
  maxBytes: number,
  accept: string,
): Promise<PinnedResponse> {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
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
          accept,
          "user-agent": "LaunchQA-verifier",
        },
      },
      (response) => {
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
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end();
  });
}

function pickAddress(addresses: string[], mode: NetworkMode): string | null {
  for (const address of addresses) {
    if (mode === "dev-fixture") {
      if (isLoopbackAddress(address)) return address;
      continue;
    }
    if (classifyAddress(address).ok) return address;
  }
  return null;
}

export async function fetchUrlBody(input: {
  url: URL;
  mode: NetworkMode;
  allowedOrigins?: string[];
  resolver?: Resolver;
  timeoutMs?: number;
  maxBytes: number;
  accept: string;
}): Promise<
  | { ok: true; status: number; headers: http.IncomingHttpHeaders; body: Buffer }
  | { ok: false; code: string; message: string }
> {
  const resolver = input.resolver ?? defaultResolver;
  const policy: UrlPolicyInput = { mode: input.mode, allowedOrigins: input.allowedOrigins };
  const verdict = evaluateUrl(input.url.href, policy);
  if (!verdict.ok) return verdict;
  const resolved = await assertResolvedAddresses(verdict.url.hostname, input.mode, resolver);
  if (!resolved.ok) return resolved;
  const addresses = await resolver(verdict.url.hostname);
  const address = pickAddress(addresses, input.mode);
  if (!address) {
    return { ok: false, code: "blocked_address", message: "No allowed address for this host." };
  }
  try {
    const response = await requestPinned(
      input.url,
      address,
      input.timeoutMs ?? 5_000,
      input.maxBytes,
      input.accept,
    );
    return { ok: true, status: response.status, headers: response.headers, body: response.body };
  } catch (error) {
    if (error instanceof Error && error.message === "timeout") {
      return { ok: false, code: "timeout", message: "Verification endpoint timed out." };
    }
    return { ok: false, code: "unreachable", message: "Verification endpoint could not be reached." };
  }
}