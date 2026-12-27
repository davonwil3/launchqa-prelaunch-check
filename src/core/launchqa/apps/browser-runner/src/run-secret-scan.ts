import type { CaptureSecretFinding, CaptureSecretScanMeta } from "../../../packages/contracts/src/scan";
import {
  scanSecretMaterial,
  secretHashKeyFromBase64OrHex,
  type SecretMaterialAsset,
} from "../../../packages/qa/src/scan-secrets";
import type { CollectedScript } from "./secret-material-collector";

export function secretHashKeyFromEnv(raw: string | undefined): Buffer | null {
  return secretHashKeyFromBase64OrHex(raw);
}

export function runSecretScan(input: {
  pages: Array<{ url: string; html: string }>;
  scripts: CollectedScript[];
  sourceMapSegments: Array<{ scriptUrl: string; file: string; content: string }>;
  skipped: Array<{ url: string; reason: string }>;
  hashKey: Buffer | null;
}): { findings: CaptureSecretFinding[]; meta: CaptureSecretScanMeta } {
  const assets: SecretMaterialAsset[] = [];
  for (const page of input.pages) {
    if (!page.html) continue;
    assets.push({
      text: page.html,
      assetUrl: page.url,
      kind: "html",
    });
  }
  for (const script of input.scripts) {
    assets.push({
      text: script.body,
      assetUrl: script.url,
      kind: script.url.includes("#inline-script") ? "inline_script" : "script_file",
      thirdParty: script.thirdParty,
    });
  }
  for (const segment of input.sourceMapSegments) {
    assets.push({
      text: segment.content,
      assetUrl: segment.scriptUrl,
      kind: "source_map",
      sourceMapFile: segment.file,
    });
  }
  const result = scanSecretMaterial({ assets, hashKey: input.hashKey });
  return {
    findings: result.findings as CaptureSecretFinding[],
    meta: {
      skippedAssets: [...input.skipped, ...result.skipped],
    },
  };
}