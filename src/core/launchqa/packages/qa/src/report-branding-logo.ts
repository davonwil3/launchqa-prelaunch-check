export const REPORT_BRANDING_LOGO_MAX_BYTES = 256 * 1024;
export const REPORT_BRANDING_LOGO_REF_PREFIX = "lqlogo:";

export type ReportBrandingLogoMime = "image/png" | "image/jpeg" | "image/webp";

export type ReportBrandingLogoBytes = {
  id: string;
  mime: ReportBrandingLogoMime;
  bytes: Buffer;
};

function readFour(bytes: Buffer, offset: number): string {
  return bytes.subarray(offset, offset + 4).toString("ascii");
}

/** Validates PNG, JPEG, or WebP by magic bytes (not file extension). */
export function detectReportBrandingLogoMime(bytes: Buffer): ReportBrandingLogoMime | null {
  if (bytes.length < 8) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 12 && readFour(bytes, 0) === "RIFF" && readFour(bytes, 8) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export function validateReportBrandingLogoBytes(
  bytes: Buffer,
): { ok: true; mime: ReportBrandingLogoMime } | { ok: false; message: string } {
  if (bytes.byteLength < 8) {
    return { ok: false, message: "Logo file is too small or unreadable." };
  }
  if (bytes.byteLength > REPORT_BRANDING_LOGO_MAX_BYTES) {
    return { ok: false, message: "Logo must be 256 KB or smaller." };
  }
  const mime = detectReportBrandingLogoMime(bytes);
  if (!mime) {
    return { ok: false, message: "Logo must be a PNG, JPEG, or WebP image." };
  }
  return { ok: true, mime };
}

export function brandingLogoImageResponse(
  bytes: Buffer,
  mime: ReportBrandingLogoMime,
  maxAgeSeconds: number,
): Response {
  const maxAge = Math.max(0, Math.min(maxAgeSeconds, 3600));
  const cacheControl = maxAge > 0 ? `private, max-age=${maxAge}` : "private, no-store";
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": cacheControl,
    },
  });
}

export function sharedReportBrandingLogoPath(shareToken: string): string {
  return `/api/v1/report-shares/${encodeURIComponent(shareToken)}/branding-logo`;
}

export function reportBrandingLogoRefId(ref: string | null | undefined): string | null {
  if (!ref || !ref.startsWith(REPORT_BRANDING_LOGO_REF_PREFIX)) return null;
  const id = ref.slice(REPORT_BRANDING_LOGO_REF_PREFIX.length);
  return id.length > 0 ? id : null;
}