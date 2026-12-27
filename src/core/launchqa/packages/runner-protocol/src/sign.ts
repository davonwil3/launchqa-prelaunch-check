import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_SKEW_MS = 60_000;

export function signRequest(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.${body}`)
    .digest("hex");
}

export function verifySignature(input: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  method: string;
  path: string;
  body: string;
  now?: number;
}): { ok: true } | { ok: false; message: string } {
  if (!input.timestamp || !input.signature) {
    return { ok: false, message: "Missing signature." };
  }
  const stamped = Number(input.timestamp);
  if (!Number.isFinite(stamped)) return { ok: false, message: "Invalid signature timestamp." };
  const now = input.now ?? Date.now();
  if (Math.abs(now - stamped) > MAX_SKEW_MS) {
    return { ok: false, message: "Signature expired." };
  }
  const expected = signRequest(input.secret, input.timestamp, input.method, input.path, input.body);
  const left = Buffer.from(expected);
  const right = Buffer.from(input.signature);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, message: "Signature mismatch." };
  }
  return { ok: true };
}
