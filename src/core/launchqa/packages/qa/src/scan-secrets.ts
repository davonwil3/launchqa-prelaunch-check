import type { SecretFinding } from "./secrets";
import {
  aggregateSecretFindings,
  scanSecretAsset,
  type ScanSecretAssetInput,
} from "./secrets";

export type SecretScanSkippedAsset = {
  url: string;
  reason: string;
};

export type SecretMaterialAsset = {
  text: string;
  assetUrl: string;
  kind: ScanSecretAssetInput["kind"];
  thirdParty?: boolean;
  sourceMapFile?: string;
};

export function scanSecretMaterial(input: {
  assets: SecretMaterialAsset[];
  hashKey: Buffer | null;
}): { findings: SecretFinding[]; skipped: SecretScanSkippedAsset[] } {
  const skipped: SecretScanSkippedAsset[] = [];
  const parts: SecretFinding[] = [];
  for (const asset of input.assets) {
    if (!asset.text) continue;
    parts.push(
      ...scanSecretAsset({
        text: asset.text,
        assetUrl: asset.assetUrl,
        kind: asset.kind,
        hashKey: input.hashKey,
        thirdParty: asset.thirdParty,
        sourceMapFile: asset.sourceMapFile,
      }),
    );
  }
  return { findings: aggregateSecretFindings(parts), skipped };
}

export function secretHashKeyFromBase64OrHex(raw: string | undefined): Buffer | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  try {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.length === 32) return decoded;
  } catch {
    return null;
  }
  return null;
}