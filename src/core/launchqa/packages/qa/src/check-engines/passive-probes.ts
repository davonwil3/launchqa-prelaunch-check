export type PassiveProbeHit = {
  path: string;
  ruleId: string;
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  evidence: string;
  fingerprintTarget: string;
};

export type PassiveProbeFetch = (
  url: string,
) => Promise<
  | { ok: true; status: number; body: string; headers: Record<string, string> }
  | { ok: false; status: number | null; message: string }
>;

type ProbeSpec = {
  path: string;
  ruleId: string;
  severity: "high" | "medium" | "low";
  title: string;
  verify: (body: string, status: number) => boolean;
  evidence: (body: string) => string;
  fingerprintTarget: string;
};

const PROBES: ProbeSpec[] = [
  {
    path: "/.git/HEAD",
    ruleId: "security.exposed.git_head",
    severity: "high",
    title: "Git metadata may be exposed",
    verify: (body, status) => status === 200 && /^ref:\s+refs\//m.test(body.trim()),
    evidence: (body) => `Body starts with: ${body.trim().slice(0, 80)}`,
    fingerprintTarget: ".git/HEAD",
  },
  {
    path: "/.env",
    ruleId: "security.exposed.env_file",
    severity: "high",
    title: "Environment file may be exposed",
    verify: (body, status) =>
      status === 200 &&
      /^(?:[A-Z][A-Z0-9_]*\s*=\s*[^\n#]+)/m.test(body) &&
      !/<!doctype html/i.test(body) &&
      !/<html/i.test(body),
    evidence: (body) => `First line: ${body.split("\n")[0]?.slice(0, 80) ?? ""}`,
    fingerprintTarget: ".env",
  },
  {
    path: "/.env.backup",
    ruleId: "security.exposed.env_backup",
    severity: "high",
    title: "Environment backup may be exposed",
    verify: (body, status) =>
      status === 200 &&
      /^(?:[A-Z][A-Z0-9_]*\s*=\s*[^\n#]+)/m.test(body) &&
      !/<html/i.test(body),
    evidence: (body) => `First line: ${body.split("\n")[0]?.slice(0, 80) ?? ""}`,
    fingerprintTarget: ".env.backup",
  },
  {
    path: "/wp-config.php.bak",
    ruleId: "security.exposed.backup",
    severity: "medium",
    title: "Backup file may be exposed",
    verify: (body, status) =>
      status === 200 && (/\$table_prefix/i.test(body) || /DB_NAME/i.test(body)) && !/<html/i.test(body),
    evidence: (body) => `Snippet: ${body.slice(0, 120).replace(/\s+/g, " ")}`,
    fingerprintTarget: "wp-config.bak",
  },
  {
    path: "/backup.zip",
    ruleId: "security.exposed.backup_archive",
    severity: "medium",
    title: "Backup archive may be exposed",
    verify: (body, status) => status === 200 && body.startsWith("PK\u0003\u0004"),
    evidence: () => "Response body begins with a ZIP local file header (PK\\x03\\x04).",
    fingerprintTarget: "backup.zip",
  },
  {
    path: "/server-status",
    ruleId: "security.exposed.server_status",
    severity: "medium",
    title: "Server status page may be exposed",
    verify: (body, status) => status === 200 && /Apache Server Status/i.test(body),
    evidence: (body) => `Snippet: ${body.slice(0, 120).replace(/\s+/g, " ")}`,
    fingerprintTarget: "server-status",
  },
];

function directoryListing(body: string, status: number): PassiveProbeHit | null {
  if (status !== 200) return null;
  if (!/index of \//i.test(body) && !/<title>\s*index of /i.test(body)) return null;
  if (!/<a\s+href=/i.test(body)) return null;
  return {
    path: "/",
    ruleId: "security.directory_listing",
    severity: "medium",
    title: "Directory listing may be enabled",
    summary: "A folder listing was returned instead of a normal page.",
    evidence: body.replace(/\s+/g, " ").slice(0, 200),
    fingerprintTarget: "directory-listing",
  };
}

const PASSIVE_PROBE_CONCURRENCY = 4;
const PASSIVE_PROBE_TIMEOUT_MS = 6_000;
const PASSIVE_PROBE_MAX_BYTES = 64_000;

export async function runPassiveSiteProbes(input: {
  origin: string;
  fetch: PassiveProbeFetch;
  signal?: AbortSignal;
}): Promise<PassiveProbeHit[]> {
  const hits: PassiveProbeHit[] = [];
  const queue = [...PROBES];
  const workers = Array.from({ length: PASSIVE_PROBE_CONCURRENCY }, async () => {
    while (queue.length > 0) {
      if (input.signal?.aborted) return;
      const spec = queue.shift();
      if (!spec) return;
      let url: string;
      try {
        url = new URL(spec.path, input.origin).toString();
      } catch {
        continue;
      }
      const response = await input.fetch(url);
      if (!response.ok || response.status >= 400) continue;
      const body = response.body.slice(0, PASSIVE_PROBE_MAX_BYTES);
      if (!spec.verify(body, response.status)) continue;
      hits.push({
        path: spec.path,
        ruleId: spec.ruleId,
        severity: spec.severity,
        title: spec.title,
        summary: `${spec.title} at ${spec.path}.`,
        evidence: spec.evidence(body),
        fingerprintTarget: spec.fingerprintTarget,
      });
    }
  });
  await Promise.all(workers);

  if (!input.signal?.aborted) {
    const listUrl = new URL("/", input.origin).toString();
    const listing = await input.fetch(listUrl);
    if (listing.ok && listing.status < 400) {
      const hit = directoryListing(listing.body.slice(0, PASSIVE_PROBE_MAX_BYTES), listing.status);
      if (hit) hits.push(hit);
    }
  }

  return hits;
}

export const PASSIVE_PROBE_LIMITS = {
  concurrency: PASSIVE_PROBE_CONCURRENCY,
  timeoutMs: PASSIVE_PROBE_TIMEOUT_MS,
  maxBytes: PASSIVE_PROBE_MAX_BYTES,
} as const;