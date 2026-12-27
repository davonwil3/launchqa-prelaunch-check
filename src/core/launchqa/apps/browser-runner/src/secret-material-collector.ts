import { createHash } from "node:crypto";

export const SECRET_SCAN_LIMITS = {
  maxScripts: 90,
  maxSourceMapFetches: 32,
  maxSourceMapConcurrency: 4,
  maxScriptBytes: 4 * 1024 * 1024,
  maxSourceMapBytes: 10 * 1024 * 1024,
  maxTotalBytes: 52 * 1024 * 1024,
  maxInlineScripts: 40,
  maxInlineScriptBytes: 256 * 1024,
} as const;

export type CollectedScript = {
  url: string;
  body: string;
  thirdParty: boolean;
};

export type SecretMaterialCollectorState = {
  scripts: CollectedScript[];
  skipped: Array<{ url: string; reason: string }>;
};

type SourceMapRef = {
  scriptUrl: string;
  mapUrl: string;
  inline: boolean;
  inlineData?: string;
};

function registrableHost(hostname: string): string {
  const host = hostname.replace(/\.$/, "").toLowerCase();
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  return parts.slice(-2).join(".");
}

function sameRegistrableDomain(left: string, right: string): boolean {
  try {
    return registrableHost(new URL(left).hostname) === registrableHost(new URL(right).hostname);
  } catch {
    return false;
  }
}

export function looksLikeScript(url: string, contentType: string | undefined): boolean {
  const lower = url.toLowerCase();
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return true;
  if (!contentType) return false;
  return /javascript|ecmascript|module/i.test(contentType);
}

function parseSourceMappingUrl(scriptBody: string, scriptUrl: string): SourceMapRef | null {
  const match = scriptBody.match(/\/\/[#@]\s*sourceMappingURL=(.+)\s*$/m) ?? scriptBody.match(/\/\*[#@]\s*sourceMappingURL=(.+?)\s*\*\//);
  if (!match?.[1]) return null;
  const raw = match[1].trim();
  if (raw.startsWith("data:")) {
    const comma = raw.indexOf(",");
    if (comma < 0) return null;
    return { scriptUrl, mapUrl: raw, inline: true, inlineData: raw.slice(comma + 1) };
  }
  try {
    return { scriptUrl, mapUrl: new URL(raw, scriptUrl).toString(), inline: false };
  } catch {
    return null;
  }
}

function decodeInlineSourceMap(data: string): string | null {
  try {
  const trimmed = data.trim();
    const payload = trimmed.startsWith("base64,") ? trimmed.slice("base64,".length) : trimmed;
    return Buffer.from(payload, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function sourcesContentFromMap(mapText: string): Array<{ file: string; content: string }> {
  try {
    const parsed = JSON.parse(mapText) as { sources?: string[]; sourcesContent?: Array<string | null> };
    const out: Array<{ file: string; content: string }> = [];
    const sources = parsed.sources ?? [];
    const contents = parsed.sourcesContent ?? [];
    for (let i = 0; i < sources.length; i += 1) {
      const content = contents[i];
      if (!content || typeof content !== "string") continue;
      out.push({ file: sources[i] ?? `source-${i}`, content });
    }
    return out;
  } catch {
    return [];
  }
}

export class SecretMaterialCollector {
  readonly #siteOrigin: string;
  readonly #robotsAllows: (pathname: string) => boolean;
  readonly #fetchMap: (url: string) => Promise<{ ok: boolean; body: string }>;
  #scriptUrls = new Set<string>();
  #totalBytes = 0;
  #sourceMapFetches = 0;
  readonly scripts: CollectedScript[] = [];
  readonly skipped: Array<{ url: string; reason: string }> = [];
  readonly #pendingMaps: SourceMapRef[] = [];
  #inlineScriptCount = 0;

  constructor(input: {
    siteOrigin: string;
    robotsAllows?: (pathname: string) => boolean;
    fetchMap?: (url: string) => Promise<{ ok: boolean; body: string }>;
  }) {
    this.#siteOrigin = input.siteOrigin;
    this.#robotsAllows = input.robotsAllows ?? (() => true);
    this.#fetchMap =
      input.fetchMap ??
      (async () => ({ ok: false, body: "" }));
  }

  get state(): SecretMaterialCollectorState {
    return { scripts: [...this.scripts], skipped: [...this.skipped] };
  }

  async noteScriptResponse(input: {
    url: string;
    contentType?: string;
    body: Buffer;
    pageUrl: string;
  }): Promise<void> {
    if (!looksLikeScript(input.url, input.contentType)) return;
    if (this.#scriptUrls.has(input.url)) return;
    if (this.scripts.length >= SECRET_SCAN_LIMITS.maxScripts) {
      this.skip(input.url, "script budget reached for this scan");
      return;
    }
    if (input.body.length > SECRET_SCAN_LIMITS.maxScriptBytes) {
      this.skip(input.url, "script exceeded size limit");
      return;
    }
    if (this.#totalBytes + input.body.length > SECRET_SCAN_LIMITS.maxTotalBytes) {
      this.skip(input.url, "total scan text budget reached");
      return;
    }
    const body = input.body.toString("utf8");
    this.#scriptUrls.add(input.url);
    this.#totalBytes += body.length;
    this.scripts.push({
      url: input.url,
      body,
      thirdParty: !sameRegistrableDomain(input.url, this.#siteOrigin),
    });
    const mapRef = parseSourceMappingUrl(body, input.url);
    if (mapRef) this.#pendingMaps.push(mapRef);
  }

  skip(url: string, reason: string): void {
    if (this.skipped.some((item) => item.url === url && item.reason === reason)) return;
    this.skipped.push({ url, reason });
  }

  /** Inline script bodies get their own scan pass for clearer line numbers than whole-page HTML. */
  noteInlineScriptsFromHtml(html: string, pageUrl: string): void {
    if (!html) return;
    const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) && this.#inlineScriptCount < SECRET_SCAN_LIMITS.maxInlineScripts) {
      const attrs = (match[1] ?? "").toLowerCase();
      if (/\bsrc\s*=/.test(attrs)) continue;
      if (/\btype\s*=\s*["']?(?:application\/json|application\/ld\+json|text\/template)/.test(attrs)) {
        continue;
      }
      const body = (match[2] ?? "").trim();
      if (body.length < 8) continue;
      if (body.length > SECRET_SCAN_LIMITS.maxInlineScriptBytes) {
        this.skip(`${pageUrl}#inline-script`, "inline script exceeded size limit");
        continue;
      }
      if (this.#totalBytes + body.length > SECRET_SCAN_LIMITS.maxTotalBytes) {
        this.skip(`${pageUrl}#inline-script`, "total scan text budget reached");
        continue;
      }
      this.#inlineScriptCount += 1;
      this.#totalBytes += body.length;
      const label = `${pageUrl}#inline-script-${this.#inlineScriptCount}`;
      this.scripts.push({
        url: label,
        body,
        thirdParty: false,
      });
      const mapRef = parseSourceMappingUrl(body, label);
      if (mapRef) this.#pendingMaps.push(mapRef);
    }
  }

  async #resolveSourceMap(ref: SourceMapRef): Promise<Array<{ scriptUrl: string; file: string; content: string }>> {
    if (this.#sourceMapFetches >= SECRET_SCAN_LIMITS.maxSourceMapFetches) {
      this.skip(ref.mapUrl, "source map fetch budget reached");
      return [];
    }
    let mapText: string | null = null;
    if (ref.inline) {
      mapText = decodeInlineSourceMap(ref.inlineData ?? "");
    } else {
      if (!sameRegistrableDomain(ref.mapUrl, this.#siteOrigin)) {
        this.skip(ref.mapUrl, "source map is on another site");
        return [];
      }
      let pathname = "/";
      try {
        pathname = new URL(ref.mapUrl).pathname;
      } catch {
        return [];
      }
      if (!this.#robotsAllows(pathname)) {
        this.skip(ref.mapUrl, "robots.txt disallows this source map");
        return [];
      }
      this.#sourceMapFetches += 1;
      const fetched = await this.#fetchMap(ref.mapUrl);
      if (!fetched.ok) {
        this.skip(ref.mapUrl, "source map could not be fetched");
        return [];
      }
      mapText = fetched.body;
    }
    if (!mapText) {
      this.skip(ref.mapUrl, "source map could not be read");
      return [];
    }
    if (mapText.length > SECRET_SCAN_LIMITS.maxSourceMapBytes) {
      this.skip(ref.mapUrl, "source map exceeded size limit");
      return [];
    }
    if (this.#totalBytes + mapText.length > SECRET_SCAN_LIMITS.maxTotalBytes) {
      this.skip(ref.mapUrl, "total scan text budget reached");
      return [];
    }
    this.#totalBytes += mapText.length;
    return sourcesContentFromMap(mapText).map((segment) => ({
      scriptUrl: ref.scriptUrl,
      file: segment.file,
      content: segment.content,
    }));
  }

  async finalizeSourceMaps(): Promise<Array<{ scriptUrl: string; file: string; content: string }>> {
    const out: Array<{ scriptUrl: string; file: string; content: string }> = [];
    const pending = [...this.#pendingMaps];
    const concurrency = SECRET_SCAN_LIMITS.maxSourceMapConcurrency;
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < pending.length) {
        const index = cursor;
        cursor += 1;
        const ref = pending[index];
        if (!ref) return;
        const segments = await this.#resolveSourceMap(ref);
        out.push(...segments);
      }
    });
    await Promise.all(workers);
    return out;
  }
}

export function scriptBodyKey(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}