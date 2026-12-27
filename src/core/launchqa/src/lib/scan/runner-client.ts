import type { PolicyDocument } from "../../../packages/contracts/src/index";
import type { PublicScanCaptureBundle } from "../../../packages/contracts/src/scan";
import { signRequest } from "../../../packages/runner-protocol/src/sign";
import { PUBLIC_SCAN_RUNNER_CAPTURE_TIMEOUT_MS } from "@/lib/scan/constants";

export type PageCapturer = ((input: {
  pages: string[];
  policy: PolicyDocument;
  signal: AbortSignal;
  delayMs: number;
  /** Public scan id for structured runner capture logs (no secrets). */
  scanId?: string;
  recordClip?: boolean;
  /** One load per page, with the phone view and the recheck done inside the same call. */
  singleLoad?: boolean;
  viewports?: Array<"desktop" | "mobile">;
  storageState?: string;
  denyFragments?: string[];
  maxPages?: number;
  /** Cuts the runner call short when the scan has less time left than the usual cap. */
  timeoutMs?: number;
}) => Promise<PublicScanCaptureBundle>) & {
  /** Asks the runner to start a browser now, ahead of the first capture. */
  warm?: () => void;
};

function pageHostForLog(pageUrl: string): string {
  try {
    return new URL(pageUrl).hostname;
  } catch {
    return "unknown-host";
  }
}

function combineSignals(signals: AbortSignal[]): AbortSignal {
  const alive = signals.filter((signal) => !signal.aborted);
  if (alive.length === 0) return AbortSignal.abort();
  if (alive.length === 1) return alive[0]!;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(alive);
  }
  const controller = new AbortController();
  for (const signal of alive) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

export function runnerPageCapturer(env: Record<string, string | undefined> = process.env): PageCapturer | null {
  const baseUrl = env.BROWSER_RUNNER_URL;
  const signingKey = env.RUNNER_SIGNING_KEY;
  if (!baseUrl || !signingKey) return null;
  const capture: PageCapturer = async (input) => {
    const path = "/v1/scan";
    const body = JSON.stringify({
      executionId: crypto.randomUUID(),
      pages: input.pages,
      policy: input.policy,
      delayMs: input.delayMs,
      ...(input.recordClip ? { recordClip: true } : {}),
      ...(input.singleLoad ? { singleLoad: true } : {}),
      ...(input.viewports?.length ? { viewports: input.viewports } : {}),
      ...(input.storageState ? { storageState: input.storageState } : {}),
      ...(input.denyFragments?.length ? { denyFragments: [...input.denyFragments] } : {}),
      ...(input.maxPages != null ? { maxPages: input.maxPages } : {}),
    });
    const timestamp = String(Date.now());
    const captureTimeoutMs = Math.min(
      input.recordClip ? PUBLIC_SCAN_RUNNER_CAPTURE_TIMEOUT_MS + 20_000 : PUBLIC_SCAN_RUNNER_CAPTURE_TIMEOUT_MS,
      input.timeoutMs ?? Number.POSITIVE_INFINITY,
    );
    const captureTimeout = AbortSignal.timeout(captureTimeoutMs);
    const signal = combineSignals([input.signal, captureTimeout]);
    const pageHost = pageHostForLog(input.pages[0] ?? "");
    const captureStartedAt = Date.now();
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-launchqa-timestamp": timestamp,
          "x-launchqa-signature": signRequest(signingKey, timestamp, "POST", path, body),
        },
        body,
        signal,
      });
    } catch (error) {
      const elapsedMs = Date.now() - captureStartedAt;
      if (captureTimeout.aborted && !input.signal.aborted) {
        console.error("public_scan_runner_capture: capture timeout", {
          scanId: input.scanId ?? null,
          pageHost,
          elapsedMs,
        });
      } else if (!input.signal.aborted) {
        console.error("public_scan_runner_capture: fetch failed", {
          scanId: input.scanId ?? null,
          pageHost,
          elapsedMs,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      console.error("public_scan_runner_capture: non-ok response", {
        scanId: input.scanId ?? null,
        pageHost,
        elapsedMs: Date.now() - captureStartedAt,
        status: response.status,
        bodyPreview: text.slice(0, 200),
      });
      throw new Error("The browser runner could not finish the scan.");
    }
    const json = (await response.json()) as Record<string, unknown>;
    if (!Array.isArray(json.captures)) throw new Error("The browser runner returned an unreadable scan.");
    const bundle: PublicScanCaptureBundle = { captures: json.captures as PublicScanCaptureBundle["captures"] };
    if (Array.isArray(json.rechecks)) bundle.rechecks = json.rechecks as PublicScanCaptureBundle["captures"];
    if (typeof json.pagesAtOnce === "number") bundle.pagesAtOnce = json.pagesAtOnce;
    if (Object.prototype.hasOwnProperty.call(json, "secretFindings")) {
      bundle.secretFindings = Array.isArray(json.secretFindings)
        ? (json.secretFindings as PublicScanCaptureBundle["secretFindings"])
        : [];
    }
    if (Object.prototype.hasOwnProperty.call(json, "secretScan")) {
      const scan = json.secretScan;
      bundle.secretScan =
        scan && typeof scan === "object" && !Array.isArray(scan)
          ? (scan as PublicScanCaptureBundle["secretScan"])
          : { skippedAssets: [] };
    }
    return bundle;
  };
  capture.warm = () => {
    const path = "/v1/warmup";
    const timestamp = String(Date.now());
    // Best effort: an older runner answers 404 and the first capture launches its own browser.
    void fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "x-launchqa-timestamp": timestamp,
        "x-launchqa-signature": signRequest(signingKey, timestamp, "POST", path, ""),
      },
      signal: AbortSignal.timeout(3_000),
    }).catch(() => undefined);
  };
  return capture;
}
