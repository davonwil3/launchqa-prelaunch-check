import { PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE } from "./public-scan-page-load";

export function partialCoverageSummary(pagesChecked: number, pagesPlanned: number): string | null {
  if (!Number.isFinite(pagesPlanned) || pagesPlanned <= 0) return null;
  if (pagesChecked >= pagesPlanned) return null;
  return `Checked ${pagesChecked} of ${pagesPlanned} pages. Some pages were too slow to load in time.`;
}

function isCoverageDetailLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.includes(PUBLIC_SCAN_SCREENSHOT_TIMEOUT_NOTE)) return true;
  if (/^Launch basics on .+: page head metadata was not available\.?$/i.test(trimmed)) return true;
  if (/^Launch basics on .+: not checked because/i.test(trimmed)) return true;
  if (/^Not checked:/i.test(trimmed)) return true;
  if (/screenshot for this page took too long/i.test(trimmed)) return true;
  if (/not opened because the scan hit its time limit/i.test(trimmed)) return true;
  if (/The scan hit its time limit\. Results below are partial/i.test(trimmed)) return true;
  if (/During a safe journey check on .+, LaunchQA skipped /i.test(trimmed)) return true;
  if (/skipped navigate: Navigation blocked/i.test(trimmed)) return true;
  return false;
}

export function isSkippedLegalLine(line: string): boolean {
  return /^Skipped legal pages \(/.test(line);
}

/** User-facing summary vs. operator detail lines for partial scans. */
export function partitionScanCoverageNotes(input: {
  pagesChecked: number;
  pagesPlanned: number | null | undefined;
  note: string | null | undefined;
  notChecked: readonly string[];
  problemDescriptions?: readonly string[];
}): { summary: string | null; details: string[] } {
  const planned =
    input.pagesPlanned != null && input.pagesPlanned > 0
      ? input.pagesPlanned
      : input.pagesChecked;
  const summary = partialCoverageSummary(input.pagesChecked, planned);

  const details: string[] = [];
  const pushDetail = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || details.includes(trimmed)) return;
    details.push(trimmed);
  };

  for (const line of input.notChecked) {
    if (isSkippedLegalLine(line)) pushDetail(line);
    else if (isCoverageDetailLine(line) || isCoverageDetailLine(`Not checked: ${line}`)) {
      pushDetail(line.startsWith("Not checked:") ? line : `Not checked: ${line}`);
    }
  }

  if (input.note) {
    for (const chunk of input.note.split(/\.\s+/)) {
      const sentence = chunk.trim();
      if (!sentence) continue;
      const normalized = sentence.endsWith(".") ? sentence : `${sentence}.`;
      if (isCoverageDetailLine(normalized)) pushDetail(normalized);
    }
  }

  for (const description of input.problemDescriptions ?? []) {
    if (isCoverageDetailLine(description)) pushDetail(description);
  }

  if (!summary) return { summary: null, details };
  return { summary, details };
}

export function problemDescriptionIsCoverageDetail(description: string): boolean {
  return isCoverageDetailLine(description);
}