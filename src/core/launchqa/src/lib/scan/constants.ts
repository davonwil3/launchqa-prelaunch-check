import { isLowCpuRunnerHost, publicScanPageCaptureConcurrency } from "../../../packages/qa/src/runner-host-capacity";

/** Wall-clock budget when a scan still runs inside a platform HTTP request (legacy / local). */
export const PUBLIC_SCAN_RUN_TIMEOUT_MS = 135_000;

/** Fly worker budget for async workspace scans (explore + capture + confirm + clips + store overhead). */
/** Hard cap (~4 minutes) for async public scans before returning partial results. */
export const PUBLIC_SCAN_WORKER_RUN_TIMEOUT_MS = 240_000;

/** Verified logged-in workspace scan wall clock (app pages + optional marketing filler). */
export const LOGGED_IN_SCAN_WORKER_RUN_TIMEOUT_MS = 15 * 60 * 1000;

/** Wall-clock limit before a running public workspace scan is marked failed in storage. */
export const PUBLIC_SCAN_MAX_RUNNING_MS = PUBLIC_SCAN_WORKER_RUN_TIMEOUT_MS + 180_000;

/** Same grace period as public scans, applied when the origin can run a logged-in scan. */
export const LOGGED_IN_SCAN_MAX_RUNNING_MS = LOGGED_IN_SCAN_WORKER_RUN_TIMEOUT_MS + 180_000;

/**
 * Kept short so a scan left behind by a crashed runner is picked up again within a few
 * minutes. A live scan renews the lease every heartbeat, however long it runs.
 */
export const WORKSPACE_PUBLIC_SCAN_JOB_LEASE_MS = 150_000;

/** Renew runner_jobs.lease_until on this interval during a long scan. */
export const WORKSPACE_PUBLIC_SCAN_JOB_HEARTBEAT_MS = 30_000;

/** Fail fast when the browser runner health endpoint does not answer. */
export const PUBLIC_SCAN_RUNNER_HEALTH_TIMEOUT_MS = 25_000;

/** Per-page runner capture deadline (matches browser-runner). */

function runnerCaptureTimeoutMs(): number {
  const fromEnv = Number.parseInt(process.env.PUBLIC_SCAN_RUNNER_CAPTURE_TIMEOUT_MS ?? "", 10);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return isLowCpuRunnerHost() ? 150_000 : 54_000;
}

/** Client timeout for one runner capture call. */
export const PUBLIC_SCAN_RUNNER_CAPTURE_TIMEOUT_MS = runnerCaptureTimeoutMs();

/**
 * Most pages per runner call, which the runner loads side by side. The call returns only when both end,
 * so pages from a failed two-page call are tried again one at a time.
 */
export const PUBLIC_SCAN_PAGE_CAPTURE_CONCURRENCY = publicScanPageCaptureConcurrency();

/** One recheck call: a single page and viewport with a clip. */
export const PUBLIC_SCAN_RECHECK_STEP_CAP_MS = 45_000;

/** Browser exploration budget inside a public scan (same 135s wall clock as capture + confirm). */
export const PUBLIC_SCAN_EXPLORATION_WALL_MS = 48_000;
export const PUBLIC_SCAN_EXPLORATION_MAX_STEPS = 55;
export const PUBLIC_SCAN_EXPLORATION_MAX_PAGES = 10;

/** Runner HTTP timeout for the exploration-only call. */
export const PUBLIC_SCAN_RUNNER_EXPLORE_TIMEOUT_MS = 52_000;

export const PUBLIC_SCAN_RUNNER_DOWN_MESSAGE =
  "The browser runner did not respond. Check that it is running and reachable, then try again.";

export const PUBLIC_SCAN_PARTIAL_NOTE =
  "The scan hit its time limit. Results below are partial; run the scan again to check remaining pages.";

export const PUBLIC_SCAN_PAGE_CAPTURE_FAILED_NOTE =
  "Some pages could not be checked because the browser runner timed out or failed.";

/** Shown in scan UI while second-pass confirm runs (phase `confirming`). */
export const PUBLIC_SCAN_CONFIRMING_PROGRESS_LABEL =
  "Rechecking findings and recording clips";

export const RUNNER_JOB_WORKSPACE_PUBLIC_SCAN = "workspace.public.scan";
export const RUNNER_JOB_PRIORITY_WORKSPACE_PUBLIC_SCAN = 5;
/** How long an accepted scan may wait behind other scans before it is treated as lost. */
export const PUBLIC_SCAN_MAX_QUEUE_WAIT_MS = 60 * 60 * 1000;
export const PUBLIC_SCAN_RETRY_BACKOFF_MS = 20_000;

export const PUBLIC_SCAN_STOPPED_PARTIAL_NOTE =
  "The scanner stopped before this scan finished. These results cover only the pages checked before it stopped.";
export const PUBLIC_SCAN_RESTARTED_FAILED_MESSAGE =
  "The scanner restarted twice before any page was checked. Run the scan again.";
