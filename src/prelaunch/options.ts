import { ALL_CHECK_IDS, type CheckId } from "./check-ids.js";

export type FailOnLevel = "errors" | "warnings" | "none";
export type ScanMode = "production" | "preview";

export type RunOptions = {
  url: string;
  confirmPermission: boolean;
  mode: ScanMode;
  failOn: FailOnLevel;
  alwaysFail: CheckId[];
  ignore: CheckId[];
  maxPages: number;
  timeoutSeconds: number;
  failOnIncomplete: boolean;
  jsonOutputPath?: string;
  installBrowser: "auto" | "false";
  summary: boolean;
};

const DEFAULT_ALWAYS_FAIL: CheckId[] = ["noindex", "robots_site", "broken_links"];

export function parseCheckIdList(raw: string | undefined, field: string): CheckId[] {
  if (raw === undefined) return [];
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const ids = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const out: CheckId[] = [];
  for (const id of ids) {
    if (!(ALL_CHECK_IDS as readonly string[]).includes(id)) {
      throw new OptionsError(`Unknown check or rule id in ${field}: ${id}`);
    }
    out.push(id as CheckId);
  }
  return out;
}

export class OptionsError extends Error {
  readonly code = "options";
}

export function parseAlwaysFail(raw: string | undefined): CheckId[] {
  if (raw === undefined) return [...DEFAULT_ALWAYS_FAIL];
  if (raw.trim() === "") return [];
  return parseCheckIdList(raw, "always-fail");
}

export function parseRunOptions(input: {
  url?: string;
  confirmPermission?: boolean | string;
  mode?: string;
  failOn?: string;
  alwaysFail?: string;
  ignore?: string;
  maxPages?: number | string;
  timeoutSeconds?: number | string;
  failOnIncomplete?: boolean | string;
  jsonOutputPath?: string;
  installBrowser?: string;
  summary?: boolean | string;
}): RunOptions {
  if (!input.url?.trim()) throw new OptionsError("url is required.");
  const confirm =
    input.confirmPermission === true ||
    input.confirmPermission === "true" ||
    input.confirmPermission === "1";
  if (!confirm) {
    throw new OptionsError(
      "Permission not confirmed. Set confirm-permission to true when you own or manage the site.",
    );
  }
  const mode = (input.mode ?? "production").trim() as ScanMode;
  if (mode !== "production" && mode !== "preview") {
    throw new OptionsError('mode must be "production" or "preview".');
  }
  const failOn = (input.failOn ?? "errors").trim() as FailOnLevel;
  if (failOn !== "errors" && failOn !== "warnings" && failOn !== "none") {
    throw new OptionsError('fail-on must be "errors", "warnings", or "none".');
  }
  const maxPages = Number(input.maxPages ?? 10);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10) {
    throw new OptionsError("max-pages must be an integer from 1 to 10.");
  }
  const timeoutSeconds = Number(input.timeoutSeconds ?? 120);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 600) {
    throw new OptionsError("timeout-seconds must be an integer from 30 to 600.");
  }
  const failOnIncomplete =
    input.failOnIncomplete === undefined ||
    input.failOnIncomplete === true ||
    input.failOnIncomplete === "true" ||
    input.failOnIncomplete === "1";
  const installRaw = (input.installBrowser ?? "auto").trim().toLowerCase();
  const installBrowser = installRaw === "false" ? "false" : installRaw === "auto" ? "auto" : null;
  if (!installBrowser) {
    throw new OptionsError('install-browser must be "auto" or "false".');
  }
  const summary =
    input.summary === undefined ||
    input.summary === true ||
    input.summary === "true" ||
    input.summary === "1";

  return {
    url: input.url.trim(),
    confirmPermission: true,
    mode,
    failOn,
    alwaysFail: parseAlwaysFail(input.alwaysFail),
    ignore: parseCheckIdList(input.ignore, "ignore"),
    maxPages,
    timeoutSeconds,
    failOnIncomplete,
    jsonOutputPath: input.jsonOutputPath?.trim() || undefined,
    installBrowser,
    summary,
  };
}