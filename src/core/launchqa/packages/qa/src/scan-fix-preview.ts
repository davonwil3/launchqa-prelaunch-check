import { scanContrastMetaFromFinding } from "./scan-fix-prompt";
import { closestPassingForeground, parseContrastDescription, parseViewportString } from "./scan-contrast";
import { isPublicSiteScanFinding } from "./public-scan-findings";
import { findingCategoryForScanProblem } from "./scan-finding-category";
import type { FindingCategory, FindingRecord, LayoutChange, QaState, VisualCapture, VisualViewport } from "./state";

export type FixPreviewContext = {
  pageUrl: string;
  viewport: VisualViewport;
  fixture: boolean;
  visualCaptureId: string | null;
  sourceArtifactId: string | null;
  requiresLiveRender: boolean;
};

function findingUxCategory(finding: FindingRecord): FindingCategory | null {
  if (finding.findingCategory) return finding.findingCategory;
  if (finding.publicScanSource) return findingCategoryForScanProblem(finding.publicScanSource);
  return null;
}

export function publicScanFixPreviewEligible(finding: FindingRecord): boolean {
  if (!isPublicSiteScanFinding(finding) || !finding.publicScanSource) return false;
  if (findingUxCategory(finding) !== "ux") return false;
  return layoutChangesForPublicScanFinding(finding).length > 0;
}

export function layoutChangesForPublicScanFinding(finding: FindingRecord): LayoutChange[] {
  if (!isPublicSiteScanFinding(finding) || !finding.publicScanSource) return [];
  const source = finding.publicScanSource;
  if (source.kind === "contrast") {
    const meta = scanContrastMetaFromFinding(finding);
    if (!meta?.selector) return [];
    if (meta.background) {
      const suggested = closestPassingForeground(meta.background, meta.minimumRatio);
      if (suggested) {
        return [{ selector: meta.selector, property: "color", value: suggested }];
      }
    }
    return [
      { selector: meta.selector, property: "color", value: "#1a1a1a" },
      { selector: meta.selector, property: "background-color", value: "#ffffff" },
    ];
  }
  if (source.kind !== "layout") return [];
  const selector = selectorForLayoutFinding(finding);
  const viewport = parseViewportString(source.viewport);
  if (!selector || !viewport) return [];
  if (source.ruleId === "overlap" || source.ruleId.startsWith("a11y.")) return [];
  if (source.ruleId === "clipping") {
    return [
      { selector, property: "overflow-wrap", value: "anywhere" },
      { selector, property: "max-width", value: "100%" },
    ];
  }
  const maxWidth = Math.max(0, viewport.width - 32);
  return [
    { selector, property: "left", value: "16px" },
    { selector, property: "max-width", value: `${maxWidth}px` },
    { selector, property: "overflow-wrap", value: "anywhere" },
  ];
}

function selectorForLayoutFinding(finding: FindingRecord): string | null {
  const fromSource = finding.publicScanSource?.element?.trim();
  if (fromSource) return fromSource;
  const parsed = parseContrastDescription(finding.summary || finding.actual);
  if (parsed?.selector) return parsed.selector;
  const measured = /^Measured contrast for (.+) is /i.exec((finding.summary || finding.actual).trim());
  if (measured?.[1]) return measured[1].trim();
  const layout = /^(.+) (?:fits the desktop|is the widest|is marked clipped|overlaps)/i.exec(
    (finding.summary || finding.actual).trim(),
  );
  return layout?.[1]?.trim() ?? null;
}

export function resolveFixPreviewContext(state: QaState, finding: FindingRecord): FixPreviewContext | null {
  const stored = finding.visualCaptureId
    ? (state.visualCaptures.find((item) => item.id === finding.visualCaptureId) ?? null)
    : null;
  if (stored?.capture.url) {
    return {
      pageUrl: stored.capture.url,
      viewport: stored.capture.viewport,
      fixture: stored.capture.fixture === true,
      visualCaptureId: stored.id,
      sourceArtifactId: stored.artifactId,
      requiresLiveRender: false,
    };
  }
  if (!isPublicSiteScanFinding(finding) || !finding.publicScanSource) return null;
  const parsed = parseViewportString(finding.publicScanSource.viewport);
  if (!parsed || !finding.publicScanSource.pageUrl) return null;
  return {
    pageUrl: finding.publicScanSource.pageUrl,
    viewport: {
      width: parsed.width,
      height: parsed.height,
      label: parsed.label ?? "desktop",
    },
    fixture: finding.fixture === true,
    visualCaptureId: null,
    sourceArtifactId: null,
    requiresLiveRender: true,
  };
}

export function defaultLayoutChangesForFinding(state: QaState, finding: FindingRecord): LayoutChange[] {
  const proposal = state.uxProposals.find((item) => item.findingId === finding.id);
  if (proposal?.changeSpec?.length) return proposal.changeSpec;
  const scanChanges = layoutChangesForPublicScanFinding(finding);
  if (scanChanges.length > 0) return scanChanges;
  return [];
}

export function visualCaptureForPreview(
  state: QaState,
  context: FixPreviewContext,
): { capture: VisualCapture; artifactId: string | null } | null {
  if (!context.visualCaptureId) return null;
  const stored = state.visualCaptures.find((item) => item.id === context.visualCaptureId);
  if (!stored) return null;
  return { capture: stored.capture, artifactId: stored.artifactId };
}