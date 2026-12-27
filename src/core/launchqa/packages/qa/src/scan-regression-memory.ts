import { comparePublicScans } from "./scan-report";
import type { PublicScanRunRecord } from "./state";

export type ScanFindingRegressionStatus = "new" | "still_open" | "fixed" | "came_back";

export type ScanRegressionSummary = {
  kind: "first" | "delta";
  newCount: number;
  fixedCount: number;
  stillOpenCount: number;
  cameBackCount: number;
  statusesByFingerprint: Record<string, ScanFindingRegressionStatus>;
};

function fingerprintSet(scan: PublicScanRunRecord): Set<string> {
  const set = new Set<string>();
  for (const problem of scan.launchBasics?.siteProblems ?? []) {
    if (problem.fingerprint) set.add(problem.fingerprint);
  }
  for (const page of scan.pages) {
    for (const problem of page.problems) {
      if (problem.fingerprint) set.add(problem.fingerprint);
    }
  }
  return set;
}

/**
 * Walk completed scans oldest-first and collect fingerprints that were marked fixed
 * at least once between consecutive scans.
 */
export function fingerprintsEverFixedBetweenScans(scansOldestFirst: PublicScanRunRecord[]): Set<string> {
  const everFixed = new Set<string>();
  for (let i = 1; i < scansOldestFirst.length; i += 1) {
    const older = scansOldestFirst[i - 1]!;
    const newer = scansOldestFirst[i]!;
    const delta = comparePublicScans(older, newer);
    for (const fp of delta.fixedFingerprints) {
      everFixed.add(fp);
    }
  }
  return everFixed;
}

/**
 * Regression memory for one completed scan versus prior scans on the same site (newest first).
 * `scansNewestFirst` must include `current` at index 0.
 */
export function scanRegressionSummary(
  scansNewestFirst: PublicScanRunRecord[],
  current: PublicScanRunRecord,
): ScanRegressionSummary {
  const previous = scansNewestFirst.find(
    (run) => run.id !== current.id && run.createdAt < current.createdAt,
  );
  if (!previous) {
    const currentFps = fingerprintSet(current);
    const statusesByFingerprint: Record<string, ScanFindingRegressionStatus> = {};
    for (const fp of currentFps) statusesByFingerprint[fp] = "new";
    return {
      kind: "first",
      newCount: currentFps.size,
      fixedCount: 0,
      stillOpenCount: 0,
      cameBackCount: 0,
      statusesByFingerprint,
    };
  }

  const priorForMemory = scansNewestFirst
    .filter((run) => run.id !== current.id && run.status === "completed")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const everFixed = fingerprintsEverFixedBetweenScans(priorForMemory);

  const delta = comparePublicScans(previous, current);
  const statusesByFingerprint: Record<string, ScanFindingRegressionStatus> = {};

  for (const fp of delta.stillOpenFingerprints) {
    statusesByFingerprint[fp] = "still_open";
  }
  for (const fp of delta.fixedFingerprints) {
    statusesByFingerprint[fp] = "fixed";
  }
  for (const fp of delta.newFingerprints) {
    statusesByFingerprint[fp] = everFixed.has(fp) ? "came_back" : "new";
  }

  const cameBackCount = delta.newFingerprints.filter((fp) => everFixed.has(fp)).length;

  return {
    kind: "delta",
    newCount: delta.newFingerprints.length - cameBackCount,
    fixedCount: delta.fixedCount,
    stillOpenCount: delta.stillOpenCount,
    cameBackCount,
    statusesByFingerprint,
  };
}