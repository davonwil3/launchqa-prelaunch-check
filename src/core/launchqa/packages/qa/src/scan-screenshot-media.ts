import { createHash, randomUUID } from "node:crypto";

export const PUBLIC_SCAN_SHOT_REF_PREFIX = "lqshot:" as const;

export type PendingScanShot = {
  id: string;
  scanId: string;
  /** Stable storage key; not the finding problem id. */
  problemId: string;
  bytes: Buffer;
};

export function isPublicScanShotRef(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(PUBLIC_SCAN_SHOT_REF_PREFIX);
}

export function decodeScanScreenshotDataUrl(value: string): Buffer | null {
  const comma = value.startsWith("data:") ? value.indexOf(",") : -1;
  const payload = comma >= 0 ? value.slice(comma + 1) : value;
  if (payload.length < 8 || payload.length > 2_100_000) return null;
  const bytes = Buffer.from(payload.replace(/\s+/g, ""), "base64");
  if (bytes.length < 8 || bytes.length > 1_500_000) return null;
  return bytes;
}

/** Registers scan screenshot bytes once and hands out shared lqshot: refs. */
export class ScanScreenshotDeduper {
  private readonly bytesToId = new Map<string, string>();
  private readonly shots = new Map<string, PendingScanShot>();

  seedShot(shot: PendingScanShot): void {
    const hash = hashBytes(shot.bytes);
    this.bytesToId.set(hash, shot.id);
    this.shots.set(shot.id, shot);
  }

  refForBytes(scanId: string, bytes: Buffer): string {
    const hash = hashBytes(bytes);
    let id = this.bytesToId.get(hash);
    if (!id) {
      id = randomUUID();
      this.bytesToId.set(hash, id);
      this.shots.set(id, {
        id,
        scanId,
        problemId: `capture:${hash.slice(0, 24)}`,
        bytes,
      });
    }
    return `${PUBLIC_SCAN_SHOT_REF_PREFIX}${id}`;
  }

  normalizeRef(scanId: string, value: string | null): string | null {
    if (!value) return null;
    if (isPublicScanShotRef(value)) return value;
    const bytes = decodeScanScreenshotDataUrl(value);
    if (!bytes) return null;
    return this.refForBytes(scanId, bytes);
  }

  pendingShots(): PendingScanShot[] {
    return [...this.shots.values()];
  }
}

function hashBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type PublicScanScreenshotUpload = {
  id: string;
  scanId: string;
  bytes: Buffer;
};

export function uploadsFromPendingShots(shots: PendingScanShot[]): PublicScanScreenshotUpload[] {
  return shots.map((shot) => ({ id: shot.id, scanId: shot.scanId, bytes: shot.bytes }));
}

/** Strip inline screenshot bytes from a scan run JSON payload (refs only). */
export function estimatedScanProblemsJsonBytes(
  problems: Array<{ screenshot: string | null }>,
): number {
  return Buffer.byteLength(JSON.stringify(problems), "utf8");
}

/** Mirrors qa-store stripState: shared refs in JSON, one row per image bytes. */
export function packPublicScanScreenshotRefs(input: {
  scanId: string;
  problemGroups: Array<Array<{ screenshot: string | null }>>;
  uploads?: PublicScanScreenshotUpload[];
}): { shots: PendingScanShot[] } {
  const deduper = new ScanScreenshotDeduper();
  for (const upload of input.uploads ?? []) {
    if (upload.scanId !== input.scanId) continue;
    deduper.seedShot({
      id: upload.id,
      scanId: upload.scanId,
      problemId: `capture:${upload.id.slice(0, 8)}`,
      bytes: upload.bytes,
    });
  }
  for (const group of input.problemGroups) {
    for (const problem of group) {
      if (typeof problem.screenshot !== "string") continue;
      problem.screenshot = deduper.normalizeRef(input.scanId, problem.screenshot);
    }
  }
  return { shots: deduper.pendingShots() };
}