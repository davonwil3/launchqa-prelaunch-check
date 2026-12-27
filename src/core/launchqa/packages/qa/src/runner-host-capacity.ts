import os from "node:os";

function positiveIntFromEnv(name: string): number | null {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** CPUs visible to this process (Fly shared-cpu-1x reports 1). */
export function runnerHostCpuCount(): number {
  const fromEnv = positiveIntFromEnv("LAUNCHQA_RUNNER_CPU_COUNT");
  if (fromEnv != null) return fromEnv;
  const parallelism = os.availableParallelism?.();
  if (typeof parallelism === "number" && parallelism > 0) return parallelism;
  return Math.max(1, os.cpus().length);
}

export function isLowCpuRunnerHost(): boolean {
  if (process.env.LAUNCHQA_RUNNER_LOW_CPU === "1") return true;
  if (process.env.LAUNCHQA_RUNNER_LOW_CPU === "0") return false;
  return false;
}

const PERFORMANCE_PUBLIC_SCAN_PAGES_AT_ONCE = 3;

/** Pages opened in parallel inside one runner /v1/scan call (single-load path). */
export function publicScanPagesAtOnce(): number {
  const fromEnv = positiveIntFromEnv("PUBLIC_SCAN_PAGES_AT_ONCE");
  if (fromEnv != null) return fromEnv;
  return isLowCpuRunnerHost() ? 1 : PERFORMANCE_PUBLIC_SCAN_PAGES_AT_ONCE;
}

/** Pages captured in parallel by the worker orchestration loop. */
export function publicScanPageCaptureConcurrency(): number {
  const fromEnv = positiveIntFromEnv("PUBLIC_SCAN_PAGE_CAPTURE_CONCURRENCY");
  if (fromEnv != null) return fromEnv;
  return isLowCpuRunnerHost() ? 1 : PERFORMANCE_PUBLIC_SCAN_PAGES_AT_ONCE;
}