import { contrastRatio } from "./visual";

/** CSS color suggestion that must pass the minimum ratio and beat the current ratio. */
export function safeContrastForegroundChange(input: {
  foreground: string | null;
  background: string | null;
  measuredRatio: number;
  minimumRatio: number;
}): { property: "color"; value: string } | null {
  const { foreground, background, measuredRatio, minimumRatio } = input;
  if (!background || !/^#[0-9a-f]{6}$/i.test(background.trim())) return null;
  const normalized = background.trim().toLowerCase();
  let candidate: string | null = null;
  for (const option of ["#ffffff", "#000000"]) {
    const ratio = contrastRatio(option, normalized);
    if (ratio != null && ratio >= minimumRatio) {
      candidate = option;
      break;
    }
  }
  if (!candidate) return null;
  const nextRatio = contrastRatio(candidate, background);
  if (nextRatio == null || nextRatio < minimumRatio || nextRatio <= measuredRatio + 0.05) return null;
  if (foreground && candidate.toLowerCase() === foreground.trim().toLowerCase()) return null;
  return { property: "color", value: candidate };
}