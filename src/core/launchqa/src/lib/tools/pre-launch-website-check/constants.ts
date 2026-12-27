export const PRELAUNCH_CHECK_PATH = "/tools/pre-launch-website-check";

export const PRELAUNCH_CHECK_TITLE = "Website launch checklist: free pre-launch check";

export const PRELAUNCH_CHECK_H1 = "Website launch checklist and free pre-launch website check";

export const PRELAUNCH_CHECK_META_DESCRIPTION =
  "Run this website launch checklist and a free pre-launch check on your URL. Get a shareable report of what needs fixing, with a hint for each. No signup.";

export const PRELAUNCH_PAGE_LIMIT = 10;
export const PRELAUNCH_AGENCY_NAME_MAX = 60;
/** Per target site (registrable domain), rolling window. */
export const PRELAUNCH_SITE_WINDOW_MS = 10 * 60 * 1000;
export const PRELAUNCH_SITE_WINDOW_LIMIT = 10;
/** Per client IP in a rolling window (durable via allowances rows). */
export const PRELAUNCH_IP_WINDOW_MS = 10 * 60 * 1000;
export const PRELAUNCH_IP_WINDOW_LIMIT = 5;
/** Backstop if someone rotates IPs slowly. */
export const PRELAUNCH_IP_DAILY_LIMIT = 25;
/** Queued + running scans site-wide before new submissions get a busy response. */
export const PRELAUNCH_GLOBAL_CONCURRENT_LIMIT = 15;
/**
 * Completed scan reservations per UTC day. At ~$0.03 marginal browser cost per run on one Fly VM,
 * 3,000 runs is about $90 of extra compute in a worst case day, which is an acceptable ceiling for a launch spike.
 */
export const PRELAUNCH_GLOBAL_DAILY_LIMIT = 3_000;
export const PRELAUNCH_DAY_MS = 24 * 60 * 60 * 1000;
export const PRELAUNCH_REPORT_TTL_MS = 30 * PRELAUNCH_DAY_MS;
export const PRELAUNCH_IN_FLIGHT_MS = 20 * 60 * 1000;
export const PRELAUNCH_CACHE_MS = 10 * 60 * 1000;
export const PRELAUNCH_RUN_TIMEOUT_MS = 120_000;
export const PRELAUNCH_FETCH_REDIRECT_LIMIT = 5;
export const PRELAUNCH_FETCH_MAX_BYTES = 1_000_000;
export const PRELAUNCH_FETCH_TIMEOUT_MS = 8_000;

export const RUNNER_JOB_FREE_PRELAUNCH_SCAN = "free.prelaunch.scan";
export const RUNNER_JOB_PRIORITY_WORKSPACE = 0;
export const RUNNER_JOB_PRIORITY_FREE_PRELAUNCH = -10;

export const READ_ONLY_NOTE =
  "Read-only check. I open public pages only, review contact form setup in the HTML without submitting anything, and never change anything on the site. Only check sites you own or manage.";

export const LIMIT_NOTE =
  "Free checks are limited per day so the beta keeps running smoothly. If you hit the limit, try again tomorrow.";