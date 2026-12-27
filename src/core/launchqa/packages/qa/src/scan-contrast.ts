import type { PublicPageCapture } from "../../contracts/src/scan";
import type { ScanContrastVerification } from "./state";
import { plainElementLabel } from "./finding-element-label";
import { contrastRatio, contrastTarget } from "./visual";

export type { ScanContrastVerification };

const DESCRIPTION_RE =
  /^Measured contrast for (.+) is ([\d.]+):1\.\s*The threshold used here is ([\d.]+):1\./;

export function parseContrastDescription(description: string): {
  selector: string;
  measuredRatio: number;
  minimumRatio: number;
} | null {
  const match = DESCRIPTION_RE.exec(description.trim());
  if (!match) return null;
  const measuredRatio = Number(match[2]);
  const minimumRatio = Number(match[3]);
  if (!Number.isFinite(measuredRatio) || !Number.isFinite(minimumRatio)) return null;
  return { selector: match[1]!.trim(), measuredRatio, minimumRatio };
}

export function parseViewportString(
  viewport: string | null,
): { width: number; height: number; label: string | null } | null {
  if (!viewport) return null;
  const match = viewport.match(/(Desktop|Mobile)\s*\((\d+)×(\d+)\)/i);
  if (!match) return null;
  return {
    label: match[1]!.toLowerCase() === "mobile" ? "mobile" : "desktop",
    width: Number(match[2]),
    height: Number(match[3]),
  };
}

export function contrastTargetLabel(minimumRatio: number): string {
  return minimumRatio >= 4.5 ? "4.5:1" : "3:1 (large text)";
}

export function elementDescription(input: {
  selector: string | null;
  accessibleName?: string | null;
  role?: string | null;
}): string {
  return plainElementLabel({
    selector: input.selector,
    accessibleName: input.accessibleName,
    role: input.role,
  });
}

/** Suggest #ffffff or #000000 when one already passes on the measured background. */
export function closestPassingForeground(background: string, minimumRatio: number): string | null {
  const normalized = background.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(normalized)) return null;
  for (const candidate of ["#ffffff", "#000000"]) {
    const ratio = contrastRatio(candidate, normalized);
    if (ratio != null && ratio >= minimumRatio) return candidate;
  }
  return null;
}

export function contrastActualDetail(input: {
  selector: string;
  accessibleName?: string | null;
  role?: string | null;
  foreground: string | null;
  background: string | null;
  measuredRatio: number;
  minimumRatio: number;
}): string {
  const target = contrastTargetLabel(input.minimumRatio);
  const colors =
    input.foreground && input.background
      ? ` foreground ${input.foreground} on background ${input.background}`
      : "";
  const element = plainElementLabel({
    selector: input.selector,
    accessibleName: input.accessibleName,
    role: input.role,
  });
  return `Measured ${input.measuredRatio.toFixed(2)}:1 contrast for ${element}${colors}. Raise to at least ${input.minimumRatio}:1 (${target}).`;
}

function boxFromCapture(capture: PublicPageCapture, selector: string) {
  const hit = capture.boxes.find((item) => item.selector === selector);
  if (!hit) return null;
  return {
    id: hit.id,
    selector: hit.selector,
    role: hit.role,
    name: hit.name,
    text: hit.text,
    x: hit.x,
    y: hit.y,
    width: hit.width,
    height: hit.height,
    color: hit.color ?? null,
    background: hit.background ?? null,
    fontSize: hit.fontSize ?? null,
  };
}

export function contrastPassesOnCaptures(
  captures: PublicPageCapture[],
  verification: ScanContrastVerification,
): boolean | null {
  const vp = verification.viewport;
  const capture =
    captures.find(
      (item) =>
        item.viewport.width === vp.width &&
        item.viewport.height === vp.height &&
        (vp.label ? item.viewport.label === vp.label : true),
    ) ?? captures.find((item) => item.viewport.label === vp.label);
  if (!capture) return null;
  const box = boxFromCapture(capture, verification.selector);
  if (!box) return null;
  const ratio = contrastRatio(box.color, box.background);
  if (ratio == null) return null;
  return ratio >= verification.minimumRatio;
}

export function contrastVerificationFromBoxes(input: {
  pageUrl: string;
  selector: string;
  viewport: { width: number; height: number; label: string | null };
  foreground: string | null;
  background: string | null;
  measuredRatio: number;
  minimumRatio: number;
  accessibleName: string | null;
  role: string | null;
}): ScanContrastVerification {
  return {
    kind: "contrast",
    pageUrl: input.pageUrl,
    selector: input.selector,
    viewport: input.viewport,
    minimumRatio: input.minimumRatio,
    foreground: input.foreground,
    background: input.background,
    accessibleName: input.accessibleName,
    role: input.role,
    measuredRatio: input.measuredRatio,
  };
}

export function minimumRatioForFontSize(fontSize: number | null | undefined): number {
  return contrastTarget({
    id: "",
    selector: "",
    role: null,
    name: null,
    text: "",
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    fontSize: fontSize ?? null,
  });
}

export const VERIFICATION_JSON_PREFIX = "launchqa-verification:";

export function appendVerificationToAcceptance(acceptance: string, verification: ScanContrastVerification): string {
  return `${acceptance.trim()}\n\n${VERIFICATION_JSON_PREFIX}${JSON.stringify(verification)}`;
}

export function parseVerificationFromAcceptance(acceptance: string): ScanContrastVerification | null {
  const index = acceptance.lastIndexOf(VERIFICATION_JSON_PREFIX);
  if (index < 0) return null;
  const json = acceptance.slice(index + VERIFICATION_JSON_PREFIX.length).trim();
  try {
    const parsed = JSON.parse(json) as ScanContrastVerification;
    if (parsed?.kind !== "contrast") return null;
    return parsed;
  } catch {
    return null;
  }
}