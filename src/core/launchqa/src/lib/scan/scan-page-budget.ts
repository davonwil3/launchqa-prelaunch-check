import {
  PUBLIC_SCAN_RUN_TIMEOUT_MS,
  PUBLIC_SCAN_WORKER_RUN_TIMEOUT_MS,
} from "@/lib/scan/constants";

/** Max wall time for broken-link HEAD checks after confirm (worker path). */
export const PUBLIC_SCAN_LINK_CHECK_MAX_MS = 18_000;

/** Parallel link-status fetches during scan report enrichment. */
export const PUBLIC_SCAN_LINK_CHECK_CONCURRENCY = 8;

export function publicScanWorkerPath(runTimeoutMs: number): boolean {
  return runTimeoutMs > PUBLIC_SCAN_RUN_TIMEOUT_MS;
}

export function publicScanRunTimeoutMs(input?: { worker?: boolean }): number {
  return input?.worker === true ? PUBLIC_SCAN_WORKER_RUN_TIMEOUT_MS : PUBLIC_SCAN_RUN_TIMEOUT_MS;
}
