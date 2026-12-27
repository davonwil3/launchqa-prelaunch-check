export type LoggedInScanLimitPlanCode = "free" | "developer" | "professional" | "agency";

/** Max authenticated app pages per logged-in scan, by commercial plan code (not customer-facing copy). */
export const LOGGED_IN_APP_PAGE_LIMIT_BY_PLAN: Record<LoggedInScanLimitPlanCode, number> = {
  free: 25,
  developer: 25,
  professional: 50,
  agency: 100,
};

/** Beta workspaces on a free/pilot grant use the elevated app-page budget. */
export const LOGGED_IN_APP_PAGE_LIMIT_BETA_FREE = 50;

export const LOGGED_IN_SCAN_WALL_MS = 15 * 60 * 1000;

/** Candidate URL cap for post-login HTML/sitemap discovery (planning applies the real budget). */
export const LOGGED_IN_DISCOVERY_CANDIDATE_LIMIT = 128;

/** Rotate seldom-checked app pages on a weekly cadence. */
export const LOGGED_IN_APP_PAGE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export const LOGGED_IN_MARKETING_EXAMPLES_PER_TEMPLATE = 1;

/** Marketing pages fill leftover app budget only after every app URL is scheduled. */
export const LOGGED_IN_MARKETING_PAGE_CAP = 10;

export const LOGGED_IN_APP_EXAMPLES_PER_TEMPLATE = 2;

export function loggedInAppPageLimit(input: {
  planCode: LoggedInScanLimitPlanCode | null;
  betaFreeGrant: boolean;
}): number {
  if (input.betaFreeGrant) return LOGGED_IN_APP_PAGE_LIMIT_BETA_FREE;
  const code = input.planCode ?? "free";
  return LOGGED_IN_APP_PAGE_LIMIT_BY_PLAN[code] ?? LOGGED_IN_APP_PAGE_LIMIT_BY_PLAN.free;
}