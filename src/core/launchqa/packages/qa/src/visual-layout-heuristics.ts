import type { VisualBox } from "./state";

const TOLERANCE_PX = 2;

/** Selectors from the browser measure script use `parent > child` chains up to 4 levels. */
export function selectorIsStrictAncestor(ancestor: string, descendant: string): boolean {
  if (!ancestor || !descendant || ancestor === descendant) return false;
  return descendant.startsWith(`${ancestor} > `);
}

export function boxesAreAncestorPair(a: VisualBox, b: VisualBox): boolean {
  return selectorIsStrictAncestor(a.selector, b.selector) || selectorIsStrictAncestor(b.selector, a.selector);
}

export function boxContains(outer: VisualBox, inner: VisualBox, tolerance = TOLERANCE_PX): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

export function boxArea(box: VisualBox): number {
  return Math.max(0, box.width) * Math.max(0, box.height);
}

export function boxIsEffectivelyHidden(box: VisualBox): boolean {
  if (box.width < 1 || box.height < 1) return true;
  if (box.ariaHidden === true) return true;
  if (typeof box.opacity === "number" && box.opacity < 0.05) return true;
  if (box.pointerEvents === "none") return true;
  return false;
}

export function hasVisibleText(box: VisualBox): boolean {
  const text = (box.text ?? "").trim();
  if (text.length >= 2) return true;
  const name = (box.name ?? "").trim();
  return name.length >= 2;
}

export function isLikelyDisabledControl(box: VisualBox): boolean {
  return box.disabled === true || box.ariaDisabled === true;
}

export function isIntentionallyEllipsed(box: VisualBox): boolean {
  const overflow = (box.textOverflow ?? "").toLowerCase();
  if (!overflow.includes("ellipsis")) return false;
  const ox = (box.overflowX ?? "").toLowerCase();
  const oy = (box.overflowY ?? "").toLowerCase();
  const hidden = (axis: string) => axis === "hidden" || axis === "clip";
  return hidden(ox) || hidden(oy);
}

export function isScrollContainerClip(box: VisualBox): boolean {
  const ox = (box.overflowX ?? "").toLowerCase();
  const oy = (box.overflowY ?? "").toLowerCase();
  const scrollish = (axis: string) => axis === "auto" || axis === "scroll";
  return scrollish(ox) || scrollish(oy);
}

export function isLineClampBox(box: VisualBox): boolean {
  return typeof box.lineClamp === "number" && box.lineClamp >= 1;
}

/** Screen-reader / skip links and similar patterns clip text on purpose. */
export function isVisuallyHiddenBox(box: VisualBox): boolean {
  const clip = (box.clip ?? "").toLowerCase();
  if (clip.includes("rect(") && (clip.includes("rect(0") || clip.includes(", 0,") || clip.includes(",0,"))) {
    return true;
  }
  const pos = (box.position ?? "").toLowerCase();
  if (pos === "absolute" || pos === "fixed") {
    if (box.width <= 4 || box.height <= 4) return true;
    if (box.x <= -200 || box.y <= -200) return true;
  }
  return false;
}

/** Icon-only and menu buttons often clip an inner span while the control stays usable. */
export function isButtonInnerLabelClip(box: VisualBox): boolean {
  if (!box.clipped) return false;
  if (/button:nth-of-type\(\d+\)\s*>\s*span:nth-of-type\(\d+\)$/i.test(box.selector)) return true;
  if (/header:nth-of-type\(\d+\)[^>]*>\s*button:nth-of-type\(\d+\)\s*>\s*(span|svg):nth-of-type\(\d+\)/i.test(box.selector)) {
    return true;
  }
  const name = (box.name ?? "").toLowerCase();
  if (name.includes("menu") && /button:nth-of-type\(\d+\)\s*>\s*(span|svg)/i.test(box.selector)) return true;
  return false;
}

const STRUCTURAL_SELECTOR = /(?:^|>\s*)(section|main|header|footer|article|nav):nth-of-type\(\d+\)(?:\s|$)/i;

export function isStructuralSurface(box: VisualBox): boolean {
  if (box.interactive === true) return false;
  if (box.role === "button" || box.role === "link" || box.role === "textbox") return false;
  return STRUCTURAL_SELECTOR.test(box.selector);
}

/** Full-bleed sections often spill a few pixels past the viewport without a real layout bug. */
export function shouldIgnoreViewportOverflow(box: VisualBox, viewport: { width: number; height: number }): boolean {
  if (box.interactive === true) return false;
  if (!isStructuralSurface(box)) return false;
  const pastRight = box.x + box.width - viewport.width;
  const pastLeft = -box.x;
  const pastBottom = box.y + box.height - viewport.height;
  const pastTop = -box.y;
  if (pastRight > 32 || pastLeft > 32 || pastBottom > 32 || pastTop > 32) return false;
  return pastRight > 1 || pastLeft > 1 || pastBottom > 1 || pastTop > 1;
}

/** Large surfaces with overflow:hidden often crop background decoration, not readable content. */
export function shouldIgnoreStructuralClip(box: VisualBox): boolean {
  if (!box.clipped || !isStructuralSurface(box)) return false;
  const area = boxArea(box);
  return area >= 120_000;
}

/** Decorative layers that should not create overlap noise in public scans. */
export function isDecorativeOverlapLayer(box: VisualBox): boolean {
  if (box.interactive === true) return false;
  if (box.role === "button" || box.role === "link" || box.role === "textbox") return false;
  if (hasVisibleText(box)) return false;
  const pos = (box.position ?? "").toLowerCase();
  const transform = (box.transform ?? "").trim().toLowerCase();
  if (transform && transform !== "none") return true;
  if (pos === "absolute" || pos === "fixed") return true;
  return false;
}

function isStrictContainmentOverlap(larger: VisualBox, smaller: VisualBox): boolean {
  if (boxesAreAncestorPair(larger, smaller)) return true;
  const largerArea = boxArea(larger);
  const smallerArea = boxArea(smaller);
  if (smallerArea < 16) return true;
  if (smallerArea >= largerArea * 0.95) return false;
  return boxContains(larger, smaller);
}

/**
 * Parent/child geometry, decorative wrappers, and zero-size boxes are not user-visible overlaps.
 */
export function shouldIgnoreOverlapPair(a: VisualBox, b: VisualBox): boolean {
  if (boxIsEffectivelyHidden(a) || boxIsEffectivelyHidden(b)) return true;
  const areaA = boxArea(a);
  const areaB = boxArea(b);
  const [larger, smaller] = areaA >= areaB ? [a, b] : [b, a];
  if (isStrictContainmentOverlap(larger, smaller)) return true;
  const aText = hasVisibleText(a);
  const bText = hasVisibleText(b);
  const aControl = a.interactive === true || a.role === "button" || a.role === "link";
  const bControl = b.interactive === true || b.role === "button" || b.role === "link";
  if (!aControl && !bControl && !(aText && bText)) return true;
  if ((aControl || aText) && (bControl || bText) && boxesAreAncestorPair(a, b)) return true;
  return false;
}

/** Clipping flags from overflow:hidden must ignore ellipsis, scroll regions, and non-text chrome. */
export function shouldIgnoreClippedBox(box: VisualBox): boolean {
  if (!box.clipped) return false;
  if (boxIsEffectivelyHidden(box)) return true;
  if (isLikelyDisabledControl(box)) return true;
  if (isIntentionallyEllipsed(box)) return true;
  if (isScrollContainerClip(box)) return true;
  if (isLineClampBox(box)) return true;
  if (isVisuallyHiddenBox(box)) return true;
  if (isButtonInnerLabelClip(box)) return true;
  if (shouldIgnoreStructuralClip(box)) return true;
  if (!hasVisibleText(box) && box.interactive !== true) return true;
  return false;
}

/** Closed menus, collapsed panels, and off-canvas regions should not surface layout findings. */
export function shouldIgnoreUnsettledOrHiddenMenuControl(box: VisualBox): boolean {
  const sel = box.selector.toLowerCase();
  if (/\[aria-expanded=["']false["']\]/i.test(sel)) return true;
  if (/\[aria-hidden=["']true["']\]/i.test(sel)) return true;
  if (/details:nth-of-type\(\d+\):not\(\[open\]\)/i.test(sel)) return true;
  if (isVisuallyHiddenBox(box)) return true;
  return false;
}

export function shouldIgnoreContrastBox(box: VisualBox): boolean {
  if (boxIsEffectivelyHidden(box)) return true;
  if (shouldIgnoreUnsettledOrHiddenMenuControl(box)) return true;
  if (isLikelyDisabledControl(box)) return true;
  if (!hasVisibleText(box) && box.interactive !== true) return true;
  if (!box.color || !box.background) return true;
  const measurable = (box as { foregroundMeasurable?: boolean; backgroundMeasurable?: boolean }).foregroundMeasurable;
  const bgMeasurable = (box as { foregroundMeasurable?: boolean; backgroundMeasurable?: boolean }).backgroundMeasurable;
  if (measurable === false || bgMeasurable === false) return true;
  return false;
}