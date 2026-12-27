/** Whether User-agent: * disallows `path` on this host (simple robots.txt parser). */
export function pathDisallowedForAllAgents(robotsTxt: string, path: string): boolean {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const lines = robotsTxt.split(/\r?\n/);
  let appliesToStar = false;
  for (const raw of lines) {
    const line = raw.split("#")[0]?.trim() ?? "";
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      appliesToStar = value === "*";
      continue;
    }
    if (!appliesToStar || key !== "disallow") continue;
    if (!value) continue;
    const rule = value.startsWith("/") ? value : `/${value}`;
    if (rule === "/") return true;
    if (normalizedPath === rule || normalizedPath.startsWith(rule)) return true;
  }
  return false;
}