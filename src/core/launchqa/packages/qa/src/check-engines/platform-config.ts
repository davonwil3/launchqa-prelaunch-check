export type PlatformConfigReview = {
  ruleId: string;
  severity: "medium" | "low";
  disposition: "needs_review";
  title: string;
  summary: string;
  evidence: string;
  fingerprintTarget: string;
};

const SUPABASE_URL = /https?:\/\/[a-z0-9-]+\.supabase\.co/i;
const FIREBASE_CONFIG =
  /apiKey\s*:\s*["'][A-Za-z0-9_-]{10,}["'][\s\S]{0,800}?authDomain\s*:\s*["'][^"']+["']/i;

export function reviewPlatformPublicConfig(text: string, source: string): PlatformConfigReview[] {
  const reviews: PlatformConfigReview[] = [];
  if (SUPABASE_URL.test(text) && /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(text)) {
    reviews.push({
      ruleId: "security.platform.supabase_public",
      severity: "medium",
      disposition: "needs_review",
      title: "Supabase client config is visible in public code",
      summary:
        "Needs review: Supabase project URL and a JWT-shaped anon key appear in client-side code. Confirm Row Level Security policies are enforced and secrets are not service_role keys.",
      evidence: `Seen in ${source}: Supabase URL and JWT-shaped key material (values redacted in stored findings).`,
      fingerprintTarget: "supabase-public",
    });
  }
  if (FIREBASE_CONFIG.test(text)) {
    reviews.push({
      ruleId: "security.platform.firebase_public",
      severity: "low",
      disposition: "needs_review",
      title: "Firebase web config is visible in public code",
      summary:
        "Needs review: Firebase apiKey and authDomain appear in client-side code. Confirm Firestore and Storage rules match your intent.",
      evidence: `Seen in ${source}: Firebase web config object (apiKey redacted in stored findings).`,
      fingerprintTarget: "firebase-public",
    });
  }
  return reviews;
}