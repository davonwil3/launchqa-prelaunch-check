import type { PolicyDocument } from "../core/launchqa/packages/contracts/src/index.js";
import { capturePublicPages } from "../core/launchqa/apps/browser-runner/src/scan.js";
import type { PageCapturer } from "../core/launchqa/src/lib/scan/runner-client.js";

process.env.LAUNCHQA_PRELAUNCH_PACKAGE = "1";

export function createLocalCapturer(): PageCapturer {
  const capture: PageCapturer = async (input) => {
    return capturePublicPages({
      pages: input.pages,
      policy: input.policy,
      signal: input.signal,
      delayMs: input.delayMs,
      timeoutMs: input.timeoutMs,
      viewports: input.viewports ?? ["desktop", "mobile"],
    });
  };
  return capture;
}

export function policyForOrigin(origin: string): PolicyDocument {
  return {
    version: 1,
    mode: "public-staging",
    allowedOrigins: [origin],
    allowedRisks: ["read_only"],
    maxRequests: 100,
    maxResponseBytes: 2_000_000,
  };
}