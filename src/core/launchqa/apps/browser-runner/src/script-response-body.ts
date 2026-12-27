import type { Response } from "playwright";
import { looksLikeScript, SECRET_SCAN_LIMITS } from "./secret-material-collector";

export const SCRIPT_RESPONSE_BODY_TIMEOUT_MS = 5_000;

export function responseLooksLikeScript(response: Response): boolean {
  if (response.request().resourceType() === "script") return true;
  return looksLikeScript(response.url(), response.headers()["content-type"]);
}

function contentLengthExceedsScriptLimit(headers: Record<string, string>): boolean {
  const raw = headers["content-length"];
  if (!raw) return false;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > SECRET_SCAN_LIMITS.maxScriptBytes;
}

export async function readScriptResponseBody(response: Response): Promise<Buffer | null> {
  if (contentLengthExceedsScriptLimit(response.headers())) return null;
  const bodyPromise = response.body().then(
    (buffer) => buffer,
    () => null as Buffer | null,
  );
  const timedOut = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), SCRIPT_RESPONSE_BODY_TIMEOUT_MS);
  });
  const buffer = await Promise.race([bodyPromise, timedOut]);
  if (!buffer || buffer.length === 0) return null;
  if (buffer.length > SECRET_SCAN_LIMITS.maxScriptBytes) return null;
  return buffer;
}