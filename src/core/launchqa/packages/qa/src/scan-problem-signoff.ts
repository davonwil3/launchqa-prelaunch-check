/** Per-problem client sign-off ids for scan reports (including legacy snapshots). */

export const SCAN_PROBLEM_SIGNOFF_ID_PREFIX = "psign:";

export function scanProblemSignoffId(problem: {
  findingId?: string | null;
  fingerprint: string;
}): string {
  const linked = typeof problem.findingId === "string" ? problem.findingId.trim() : "";
  if (linked) return linked;
  const fingerprint = problem.fingerprint.trim();
  return `${SCAN_PROBLEM_SIGNOFF_ID_PREFIX}${fingerprint}`;
}

export type ScanBodyWithSignoffProblems = {
  pages: Array<{
    problems: Array<{ findingId?: string | null; fingerprint: string }>;
  }>;
};

export function enrichScanBodySignoffIds<T extends ScanBodyWithSignoffProblems>(scan: T): T {
  return {
    ...scan,
    pages: scan.pages.map((page) => ({
      ...page,
      problems: page.problems.map((problem) => ({
        ...problem,
        findingId: scanProblemSignoffId(problem),
      })),
    })),
  };
}