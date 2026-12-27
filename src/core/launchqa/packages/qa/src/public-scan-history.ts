import type { PublicScanRunRecord } from "./state";

/** Completed public scans for one org and site origin, newest first. */
export function completedPublicScansForSite(
  runs: PublicScanRunRecord[],
  organizationId: string,
  origin: string,
): PublicScanRunRecord[] {
  return runs
    .filter(
      (run) =>
        run.organizationId === organizationId &&
        run.origin === origin &&
        run.status === "completed",
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Latest completed scan for the same site strictly before `beforeCreatedAt`,
 * excluding `excludeScanId` when provided.
 */
export function previousCompletedPublicScan(
  runs: PublicScanRunRecord[],
  input: { organizationId: string; origin: string; beforeCreatedAt: string; excludeScanId?: string },
): PublicScanRunRecord | null {
  const before = input.beforeCreatedAt;
  const candidates = completedPublicScansForSite(runs, input.organizationId, input.origin).filter(
    (run) => run.createdAt < before && run.id !== input.excludeScanId,
  );
  return candidates[0] ?? null;
}