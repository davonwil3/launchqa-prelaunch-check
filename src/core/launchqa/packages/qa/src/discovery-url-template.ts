const ID_SEGMENT =
  /^(?:\d{1,20}|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{16,64})$/i;

/** Collapse numeric and id-like path segments so /product/1 and /product/2 share one template. */
export function urlPathTemplate(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  return `/${parts.map((part) => (ID_SEGMENT.test(part) ? ":id" : part.toLowerCase())).join("/")}`;
}

export function urlTemplateKey(url: string, baseUrl: string): string | null {
  try {
    const parsed = new URL(url, baseUrl);
    const base = new URL(baseUrl);
    if (parsed.origin !== base.origin) return null;
    const query = [...parsed.searchParams.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("&");
    const path = urlPathTemplate(parsed.pathname || "/");
    return query ? `${path}?${query}` : path;
  } catch {
    return null;
  }
}