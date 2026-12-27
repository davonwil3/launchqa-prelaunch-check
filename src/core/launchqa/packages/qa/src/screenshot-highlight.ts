import type { HighlightBox } from "./state";

export type ScreenshotHighlightRegion = HighlightBox & {
  viewportWidth: number;
  viewportHeight: number;
};

export type PixelRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PercentRect = {
  left: string;
  top: string;
  width: string;
  height: string;
};

/** Map viewport coordinates to natural image pixels (object-contain uses full width/height when aspect matches). */
export function scaleHighlightToImagePixels(
  highlight: ScreenshotHighlightRegion,
  imageWidth: number,
  imageHeight: number,
): PixelRect | null {
  if (
    imageWidth < 1 ||
    imageHeight < 1 ||
    highlight.viewportWidth < 1 ||
    highlight.viewportHeight < 1 ||
    highlight.width < 1 ||
    highlight.height < 1
  ) {
    return null;
  }
  const scaleX = imageWidth / highlight.viewportWidth;
  const scaleY = imageHeight / highlight.viewportHeight;
  return {
    left: highlight.x * scaleX,
    top: highlight.y * scaleY,
    width: highlight.width * scaleX,
    height: highlight.height * scaleY,
  };
}

export function scaleHighlightToPercent(highlight: ScreenshotHighlightRegion): PercentRect | null {
  if (
    highlight.viewportWidth < 1 ||
    highlight.viewportHeight < 1 ||
    highlight.width < 1 ||
    highlight.height < 1
  ) {
    return null;
  }
  return {
    left: `${(highlight.x / highlight.viewportWidth) * 100}%`,
    top: `${(highlight.y / highlight.viewportHeight) * 100}%`,
    width: `${(highlight.width / highlight.viewportWidth) * 100}%`,
    height: `${(highlight.height / highlight.viewportHeight) * 100}%`,
  };
}

export function highlightRegionFromBox(
  box: HighlightBox,
  viewport: { width: number; height: number },
): ScreenshotHighlightRegion | null {
  if (box.width < 1 || box.height < 1 || viewport.width < 1 || viewport.height < 1) return null;
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  };
}