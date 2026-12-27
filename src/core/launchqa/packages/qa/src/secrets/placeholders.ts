const PLACEHOLDER = /xxxx|your_|example|placeholder|<[^>]+>|changeme|dummy|fake_|test_only|not_a_real/i;
const REPEAT_CHAR = /^(.)\1{7,}$/;
const AWS_EXAMPLE = "AKIAIOSFODNN7EXAMPLE";

export function isPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed === AWS_EXAMPLE) return true;
  if (PLACEHOLDER.test(trimmed)) return true;
  if (REPEAT_CHAR.test(trimmed.replace(/[_-]/g, ""))) return true;
  return false;
}