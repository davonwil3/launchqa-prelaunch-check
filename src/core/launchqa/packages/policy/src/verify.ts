import type { NetworkMode } from "../../contracts/src/index";
import { evaluateUrl, type UrlPolicyInput } from "./network";
import { fetchUrlBody } from "./verify-http";

export type VerifyResult =
  | { ok: true; origin: string; token: string }
  | { ok: false; code: string; message: string };

export { defaultResolver } from "./verify-http";

export async function fetchWellKnownToken(input: {
  baseUrl: string;
  mode: NetworkMode;
  allowedOrigins?: string[];
  resolver?: import("./network").Resolver;
  timeoutMs?: number;
  redirectLimit?: number;
}): Promise<VerifyResult> {
  const policy: UrlPolicyInput = { mode: input.mode, allowedOrigins: input.allowedOrigins };
  let current = input.baseUrl;
  const redirects = input.redirectLimit ?? 2;
  const initialOrigin = new URL(current).origin;
  for (let hop = 0; hop <= redirects; hop += 1) {
    const verdict = evaluateUrl(current, policy);
    if (!verdict.ok) return verdict;
    if (verdict.url.origin !== initialOrigin) {
      return {
        ok: false,
        code: "cross_origin_redirect",
        message: "Verification redirected to another site.",
      };
    }
    const target = new URL("/.well-known/launchqa-verification", verdict.url.origin);
    const response = await fetchUrlBody({
      url: target,
      mode: input.mode,
      allowedOrigins: input.allowedOrigins,
      resolver: input.resolver,
      timeoutMs: input.timeoutMs ?? 5_000,
      maxBytes: 4_096,
      accept: "text/plain",
    });
    if (!response.ok) return response;
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (!location || hop === redirects) {
        return { ok: false, code: "redirect", message: "Verification redirect was rejected." };
      }
      const next = new URL(location, verdict.url);
      if (next.origin !== initialOrigin) {
        return {
          ok: false,
          code: "cross_origin_redirect",
          message: "Verification redirected to another site.",
        };
      }
      current = next.href;
      continue;
    }
    if (response.status !== 200) {
      return { ok: false, code: "verification_http", message: "Verification endpoint did not return a token." };
    }
    const token = response.body.toString("utf8").trim();
    if (!token || token.length > 200) {
      return { ok: false, code: "verification_token", message: "Verification token was empty." };
    }
    return { ok: true, origin: verdict.url.origin, token };
  }
  return { ok: false, code: "redirect", message: "Verification redirect was rejected." };
}