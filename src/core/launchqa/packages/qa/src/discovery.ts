const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
]);

export type DiscoveryLimits = {
  maxPages: number;
  maxDepth: number;
  maxActions: number;
  maxDurationMs: number;
};

export const DEFAULT_DISCOVERY_LIMITS: DiscoveryLimits = {
  maxPages: 20,
  maxDepth: 3,
  maxActions: 100,
  maxDurationMs: 5 * 60 * 1000,
};

export type PageObservation = {
  url: string;
  title: string;
  depth: number;
  role: string | null;
  links: Array<{ href: string; text: string }>;
  elements: Array<{ role: string; name: string }>;
  forms: Array<{ name: string; fields: string[] }>;
  consoleSignals?: string[];
  accessibility?: Array<{ role: string; name: string }>;
  domSummary?: string;
  routeFrom?: string | null;
  evidenceId: string;
  observedAt?: string;
};

export type ObservedFactDraft = {
  type: string;
  key: string;
  value: string;
  evidenceIds: string[];
};

export type DiscoveryGraph = {
  partial: boolean;
  stopReason: string | null;
  pages: string[];
  facts: ObservedFactDraft[];
  ignored: string[];
  workflows: Array<{ key: string; name: string; role: string | null; page: string; evidenceIds: string[] }>;
  routes: Array<{ from: string; to: string; evidenceIds: string[] }>;
};

export function normalizeDiscoveryUrl(raw: string, baseUrl: string): string | null {
  let url: URL;
  let base: URL;
  try {
    base = new URL(baseUrl);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.origin !== base.origin) return null;
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
      url.searchParams.delete(key);
    }
  }
  const params = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  url.search = "";
  for (const [key, value] of params) url.searchParams.append(key, value);
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  if (/\/(calendar|page)\/\d{3,}/.test(url.pathname)) return null;
  const page = url.searchParams.get("page");
  if (page && Number(page) > 3) return null;
  return url.toString();
}

export function redactSignal(text: string): string {
  return text
    .replace(/(authorization:\s*bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/(password|token|secret|api[_-]?key|cookie)\s*[:=]\s*([^\s&]+)/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function discoverFromObservations(input: {
  baseUrl: string;
  observations: PageObservation[];
  limits?: Partial<DiscoveryLimits>;
  startedAt?: string;
}): DiscoveryGraph {
  const limits = { ...DEFAULT_DISCOVERY_LIMITS, ...input.limits };
  const facts: ObservedFactDraft[] = [];
  const pages: string[] = [];
  const ignored: string[] = [];
  const workflows: DiscoveryGraph["workflows"] = [];
  const routes: DiscoveryGraph["routes"] = [];
  const seen = new Set<string>();
  let actions = 0;
  let partial = false;
  let stopReason: string | null = null;
  const started = input.startedAt ? Date.parse(input.startedAt) : null;

  const stop = (reason: string) => {
    partial = true;
    stopReason = reason;
  };

  for (const observation of input.observations) {
    if (pages.length >= limits.maxPages) {
      stop(`Stopped after ${limits.maxPages} pages.`);
      break;
    }
    if (actions >= limits.maxActions) {
      stop(`Stopped after ${limits.maxActions} actions.`);
      break;
    }
    if (
      started !== null &&
      observation.observedAt &&
      Date.parse(observation.observedAt) - started > limits.maxDurationMs
    ) {
      stop("Stopped at the discovery time limit.");
      break;
    }
    if (observation.depth > limits.maxDepth) {
      ignored.push(`${observation.url} is deeper than the discovery limit.`);
      continue;
    }

    const normalized = normalizeDiscoveryUrl(observation.url, input.baseUrl);
    if (!normalized) {
      ignored.push(`${observation.url} is outside the approved origin or not a stable URL.`);
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    pages.push(normalized);
    actions += 1;

    facts.push({
      type: "page",
      key: `page:${normalized}`,
      value: observation.title.slice(0, 180) || normalized,
      evidenceIds: [observation.evidenceId],
    });

    if (observation.role) {
      facts.push({
        type: "role",
        key: `role:${normalized}`,
        value: observation.role.slice(0, 80),
        evidenceIds: [observation.evidenceId],
      });
    }

    for (const link of observation.links) {
      if (actions >= limits.maxActions) {
        stop(`Stopped after ${limits.maxActions} actions.`);
        break;
      }
      actions += 1;
      const target = normalizeDiscoveryUrl(link.href, input.baseUrl);
      if (!target) {
        ignored.push(`Ignored link ${link.href} from ${normalized}.`);
        continue;
      }
      facts.push({
        type: "link",
        key: `link:${normalized}->${target}`,
        value: link.text.slice(0, 160) || target,
        evidenceIds: [observation.evidenceId],
      });
    }

    for (const element of observation.elements) {
      if (actions >= limits.maxActions) {
        stop(`Stopped after ${limits.maxActions} actions.`);
        break;
      }
      actions += 1;
      facts.push({
        type: "element",
        key: `element:${normalized}:${element.role}:${element.name}`.slice(0, 180),
        value: `${element.role} ${element.name}`.slice(0, 180),
        evidenceIds: [observation.evidenceId],
      });
    }

    for (const form of observation.forms) {
      facts.push({
        type: "form",
        key: `form:${normalized}:${form.name}`.slice(0, 180),
        value: form.fields.slice(0, 12).join(", ").slice(0, 180),
        evidenceIds: [observation.evidenceId],
      });
    }

    for (const signal of observation.consoleSignals ?? []) {
      const redacted = redactSignal(signal);
      if (!redacted) continue;
      facts.push({
        type: "console",
        key: `console:${normalized}:${redacted}`.slice(0, 180),
        value: redacted,
        evidenceIds: [observation.evidenceId],
      });
    }

    for (const node of observation.accessibility ?? []) {
      if (actions >= limits.maxActions) {
        stop(`Stopped after ${limits.maxActions} actions.`);
        break;
      }
      actions += 1;
      const name = redactSignal(node.name);
      if (!name) continue;
      facts.push({
        type: "accessibility",
        key: `a11y:${normalized}:${node.role}:${name}`.slice(0, 180),
        value: `${node.role} ${name}`.slice(0, 180),
        evidenceIds: [observation.evidenceId],
      });
    }

    if (observation.domSummary) {
      const summary = redactSignal(observation.domSummary);
      if (summary) {
        facts.push({
          type: "dom",
          key: `dom:${normalized}`,
          value: summary,
          evidenceIds: [observation.evidenceId],
        });
      }
    }

    if (observation.routeFrom) {
      const from = normalizeDiscoveryUrl(observation.routeFrom, input.baseUrl);
      if (from) {
        routes.push({ from, to: normalized, evidenceIds: [observation.evidenceId] });
        facts.push({
          type: "route",
          key: `route:${from}->${normalized}`,
          value: `${from} -> ${normalized}`,
          evidenceIds: [observation.evidenceId],
        });
      }
    }

    if (observation.forms.length > 0) {
      const name = observation.forms[0]?.name?.slice(0, 80) || observation.title.slice(0, 80);
      workflows.push({
        key: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "observed-flow",
        name,
        role: observation.role,
        page: normalized,
        evidenceIds: [observation.evidenceId],
      });
    }
  }

  return { partial, stopReason, pages, facts, ignored, workflows, routes };
}
