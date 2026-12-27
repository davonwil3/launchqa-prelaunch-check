export type PageLayoutMetrics = {
  documentScrollWidth: number;
  documentClientWidth: number;
  viewportInnerWidth: number;
};

const HORIZONTAL_OVERFLOW_TOLERANCE_PX = 2;

export function documentHasHorizontalOverflow(metrics: PageLayoutMetrics): boolean {
  const viewport = metrics.viewportInnerWidth || metrics.documentClientWidth;
  return metrics.documentScrollWidth > viewport + HORIZONTAL_OVERFLOW_TOLERANCE_PX;
}

/** Fallback when older captures lack layout metrics from the runner. */
export function estimatePageLayoutMetrics(input: {
  viewportWidth: number;
  boxes: Array<{ x: number; width: number }>;
}): PageLayoutMetrics {
  const maxRight = input.boxes.reduce((max, box) => Math.max(max, box.x + box.width), input.viewportWidth);
  return {
    documentScrollWidth: maxRight,
    documentClientWidth: input.viewportWidth,
    viewportInnerWidth: input.viewportWidth,
  };
}

export function resolvePageLayoutMetrics(
  metrics: PageLayoutMetrics | null | undefined,
  fallback: PageLayoutMetrics,
): PageLayoutMetrics {
  if (
    metrics &&
    typeof metrics.documentScrollWidth === "number" &&
    typeof metrics.viewportInnerWidth === "number"
  ) {
    return metrics;
  }
  return fallback;
}