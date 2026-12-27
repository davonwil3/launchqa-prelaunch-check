import { createHash, createHmac } from "node:crypto";

const FALLBACK_HMAC_KEY = Buffer.from("launchqa-secret-scan-test-only-key-32b", "utf8");

/** HMAC-SHA256 hex digest used for deduplication; not reversible without the server key. */
export function secretValueHash(value: string, hashKey: Buffer | null): string {
  const key = hashKey ?? FALLBACK_HMAC_KEY;
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}