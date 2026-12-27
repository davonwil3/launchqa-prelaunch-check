/** Hostname key for comparing apex and www (not full eTLD+1). */
export function publicScanHostnameKey(originOrUrl: string): string {
  try {
    const host = new URL(originOrUrl).hostname.toLowerCase().replace(/\.$/, "");
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return originOrUrl.toLowerCase();
  }
}

/** True when two origins are the same site for public scan redirects (apex vs www). */
export function samePublicScanSite(leftOrigin: string, rightOrigin: string): boolean {
  if (leftOrigin === rightOrigin) return true;
  return publicScanHostnameKey(leftOrigin) === publicScanHostnameKey(rightOrigin);
}