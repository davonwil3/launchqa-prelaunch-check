import { normalizeDiscoveryUrl } from "./discovery";
import { extractAnchors } from "./site-scan";

const SHELL_TAG_PATTERN = /<(nav|header|aside)\b[^>]*>[\s\S]*?<\/\1>/gi;

/** A public site's structure includes its footer. */
export const PUBLIC_STRUCTURE_TAG_PATTERN = /<(nav|header|aside|footer)\b[^>]*>[\s\S]*?<\/\1>/gi;

export const TOP_NAV_TAG_PATTERN = /<(nav|header)\b[^>]*>[\s\S]*?<\/\1>/gi;

function roleNavigationBlocks(html: string): string[] {
  const blocks: string[] = [];
  const openTag = /<[^>]*\brole\s*=\s*["']navigation["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = openTag.exec(html)) && blocks.length < 12) {
    const start = match.index ?? 0;
    blocks.push(html.slice(start, start + 12_000));
  }
  return blocks;
}

/** Same-origin links from nav, header, sidebar, and role=navigation on the post-login landing page. */
export function extractLoggedInShellPinUrls(
  html: string,
  origin: string,
  tagPattern: RegExp = SHELL_TAG_PATTERN,
): string[] {
  const seen = new Set<string>();
  const pins: string[] = [];
  const consider = (chunk: string) => {
    for (const anchor of extractAnchors(chunk)) {
      const normalized = normalizeDiscoveryUrl(anchor.href, origin);
      if (!normalized) continue;
      try {
        if (new URL(normalized).origin !== origin) continue;
      } catch {
        continue;
      }
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      pins.push(normalized);
    }
  };

  for (const block of roleNavigationBlocks(html)) {
    consider(block);
  }
  let tagMatch: RegExpExecArray | null;
  const tags = new RegExp(tagPattern);
  while ((tagMatch = tags.exec(html)) && pins.length < 80) {
    consider(tagMatch[0]);
  }

  return pins;
}