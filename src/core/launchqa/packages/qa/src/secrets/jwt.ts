export type JwtRoleClass =
  | "service_role"
  | "anon"
  | "authenticated"
  | "other"
  | "undecodable";

export function classifyJwtToken(token: string): JwtRoleClass {
  const parts = token.split(".");
  if (parts.length < 2) return "undecodable";
  try {
    const payloadJson = base64UrlDecode(parts[1] ?? "");
    const payload = JSON.parse(payloadJson) as { role?: unknown };
    if (payload.role === "service_role") return "service_role";
    if (payload.role === "anon") return "anon";
    if (payload.role === "authenticated") return "authenticated";
    return "other";
  } catch {
    return "undecodable";
  }
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, "base64").toString("utf8");
}

/** Build a minimal fake JWT for tests (unsigned). */
export function fakeJwtPayload(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString("base64url");
  return `${header}.${payload}.fixturesignaturepart`;
}