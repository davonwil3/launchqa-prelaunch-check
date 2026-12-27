/**
 * Third-party hosts a scan does not load: they delay pages, can keep them from ever settling, and are not
 * part of the site being checked. Payment and sign-in providers are deliberately not on this list.
 */
const BLOCKED_HOSTS = [
  // Ads
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "amazon-adsystem.com",
  "adnxs.com",
  "criteo.com",
  "criteo.net",
  "taboola.com",
  "outbrain.com",
  "ads-twitter.com",
  "ads.linkedin.com",
  "snap.licdn.com",
  "connect.facebook.net",
  "analytics.tiktok.com",
  "bat.bing.com",
  "ct.pinterest.com",
  "redditstatic.com",
  "carbonads.com",
  "carbonads.net",
  "buysellads.com",
  "ethicalads.io",
  // Analytics
  "google-analytics.com",
  "analytics.google.com",
  "hotjar.com",
  "hotjar.io",
  "clarity.ms",
  "segment.com",
  "segment.io",
  "mixpanel.com",
  "mxpnl.com",
  "amplitude.com",
  "heapanalytics.com",
  "fullstory.com",
  "posthog.com",
  "plausible.io",
  "scorecardresearch.com",
  "quantserve.com",
  "stats.wp.com",
  "nr-data.net",
  "js-agent.newrelic.com",
  "browser-intake-datadoghq.com",
  "hs-analytics.net",
  "hs-scripts.com",
  // Tag managers
  "googletagmanager.com",
  "tags.tiqcdn.com",
  "adobedtm.com",
  // Chat widgets
  "intercom.io",
  "intercomcdn.com",
  "drift.com",
  "driftt.com",
  "crisp.chat",
  "tawk.to",
  "zdassets.com",
  "livechatinc.com",
  "olark.com",
  "tidio.co",
  // Video
  "youtube.com",
  "youtube-nocookie.com",
  "ytimg.com",
  "vimeo.com",
  "vimeocdn.com",
  "wistia.com",
  "wistia.net",
  "vidyard.com",
  "loom.com",
] as const;

const isWithin = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`);

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The listed third-party host this request goes to, or null. The scanned site's own hosts never count. */
export function blockedThirdPartyHost(url: string, pageUrl: string): string | null {
  const host = hostOf(url);
  const pageHost = hostOf(pageUrl)?.replace(/^www\./, "");
  if (!host || (pageHost && (isWithin(host, pageHost) || isWithin(pageHost, host)))) return null;
  return BLOCKED_HOSTS.some((listed) => isWithin(host, listed)) ? host : null;
}

/** Third-party hosts and web fonts are not fetched. The page's own navigation is never blocked. */
export function shouldSkipScanRequest(input: {
  url: string;
  pageUrl: string;
  resourceType: string;
  mainNavigation: boolean;
}): boolean {
  if (input.mainNavigation) return false;
  return input.resourceType === "font" || blockedThirdPartyHost(input.url, input.pageUrl) != null;
}
