/** Long CSP values must not be truncated before directive checks (object-src near the end). */
export const SECURITY_HEADER_VALUE_MAX_BYTES = 16_384;

export function truncateSecurityHeaderValue(value: string): string {
  if (value.length <= SECURITY_HEADER_VALUE_MAX_BYTES) return value;
  return value.slice(0, SECURITY_HEADER_VALUE_MAX_BYTES);
}