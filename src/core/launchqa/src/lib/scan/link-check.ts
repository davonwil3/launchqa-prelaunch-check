import type { NetworkMode } from "../../../packages/contracts/src/index";
import type { PublicPageCapture } from "../../../packages/contracts/src/scan";
import { fetchPublic } from "../../../packages/policy/src/public-fetch";
import type { Resolver } from "../../../packages/policy/src/network";
import { isDeniedScanPageUrl } from "../../../packages/qa/src/deny-path";
import { collectLinkTargets, type BrokenLink } from "../../../packages/qa/src/site-scan";
import {
  PUBLIC_SCAN_LINK_CHECK_CONCURRENCY,
  PUBLIC_SCAN_LINK_CHECK_MAX_MS,
} from "./scan-page-budget";

export function isDefiniteBrokenLinkStatus(status: number): boolean {
  return status === 404 || status === 410 || status >= 500;
}

export async function linkStatus(
  url: string,
  mode: NetworkMode,
  origin: string,
  resolver: Resolver,
): Promise<number | null> {
  const response = await fetchPublic({
    url,
    mode,
    allowedOrigins: [origin],
    resolver,
    sameOriginAs: origin,
    headersOnly: true,
    followRedirects: true,
    redirectLimit: 5,
    timeoutMs: 8_000,
    maxBytes: 1024,
  });
  if (!response.ok) return null;
  return response.status;
}

async function linkStatusWithRetry(
  url: string,
  mode: NetworkMode,
  origin: string,
  resolver: Resolver,
): Promise<number | null> {
  let status = await linkStatus(url, mode, origin, resolver);
  if (status == null) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    status = await linkStatus(url, mode, origin, resolver);
  }
  return status;
}

type LinkTarget = ReturnType<typeof collectLinkTargets>[number];

/** Returns broken same-origin links. When requireAllChecks is true (re-check), null if any target could not be checked. */
export async function brokenLinksForCaptures(input: {
  captures: PublicPageCapture[];
  pages: string[];
  mode: NetworkMode;
  origin: string;
  resolver: Resolver;
  pause?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Re-check path: fail closed when any link is unknown. Scan path: skip unknown links. */
  requireAllChecks?: boolean;
  /** Test hook: substitute per-link status resolution. */
  resolveLinkStatus?: (target: LinkTarget) => Promise<number | null>;
  maxWallMs?: number;
  concurrency?: number;
}): Promise<BrokenLink[] | null> {
  const pause = input.pause ?? (() => Promise.resolve());
  const requireAll = input.requireAllChecks === true;
  const targets = collectLinkTargets(input.captures, input.pages).filter(
    (target) => !isDeniedScanPageUrl(target.url),
  );
  const brokenLinks: BrokenLink[] = [];
  const maxWallMs = input.maxWallMs ?? PUBLIC_SCAN_LINK_CHECK_MAX_MS;
  const concurrency = Math.max(1, input.concurrency ?? PUBLIC_SCAN_LINK_CHECK_CONCURRENCY);
  const started = Date.now();
  let index = 0;
  let unknown = false;

  const worker = async () => {
    while (index < targets.length) {
      if (input.signal?.aborted) return;
      if (Date.now() - started >= maxWallMs) return;
      const target = targets[index];
      index += 1;
      if (!target) return;
      await pause(0);
      if (input.signal?.aborted) return;
      const status = input.resolveLinkStatus
        ? await input.resolveLinkStatus(target)
        : await linkStatusWithRetry(target.url, input.mode, input.origin, input.resolver);
      if (status == null) {
        if (requireAll) unknown = true;
        continue;
      }
      if (isDefiniteBrokenLinkStatus(status)) {
        brokenLinks.push({ url: target.url, status, text: target.text, from: target.from });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length || 1) }, () => worker()));
  if (unknown && requireAll) return null;
  return brokenLinks;
}