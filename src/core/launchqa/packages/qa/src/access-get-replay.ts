import { normalizeRoute } from "./fingerprint";
import type { AccountObservation } from "./access-lane-engine";

export type WorkerTestAccountMeta = {
  secretPurpose: string;
  role: string | null;
  tenantLabel: string | null;
};

export type AccessGetReplayRequest = {
  url: string;
  routePattern: string;
  actorPurpose: string;
  reason: "cross_tenant" | "role" | "id_swap";
};

const ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function segmentLooksLikeId(segment: string): boolean {
  if (ID_SEGMENT.test(segment)) return true;
  return /^\d+$/.test(segment) && segment.length >= 2;
}

/** Swap IDs observed in another account's URL into this sample URL (same route pattern only). */
export function swapUrlWithObservedIds(sampleUrl: string, donorUrl: string): string | null {
  try {
    const sample = new URL(sampleUrl);
    const donor = new URL(donorUrl);
    if (normalizeRoute(sample.toString()) !== normalizeRoute(donor.toString())) return null;
    const sampleParts = sample.pathname.split("/").filter(Boolean);
    const donorParts = donor.pathname.split("/").filter(Boolean);
    if (sampleParts.length !== donorParts.length) return null;
    let changed = false;
    const next = sampleParts.map((part, index) => {
      const donorPart = donorParts[index];
      if (segmentLooksLikeId(part) && donorPart && segmentLooksLikeId(donorPart) && part !== donorPart) {
        changed = true;
        return donorPart;
      }
      return part;
    });
    if (!changed) return null;
    sample.pathname = `/${next.join("/")}`;
    return sample.toString();
  } catch {
    return null;
  }
}

export function planAccessGetReplays(input: {
  accounts: WorkerTestAccountMeta[];
  observationsByPurpose: Map<string, AccountObservation[]>;
}): AccessGetReplayRequest[] {
  const requests: AccessGetReplayRequest[] = [];
  const seen = new Set<string>();
  const byPurpose = input.observationsByPurpose;
  const purposes = [...byPurpose.keys()];
  if (purposes.length < 2) return requests;

  const metaByPurpose = new Map(input.accounts.map((account) => [account.secretPurpose, account]));

  for (const actorPurpose of purposes) {
    const actor = metaByPurpose.get(actorPurpose);
    if (!actor) continue;
    for (const [ownerPurpose, observations] of byPurpose) {
      if (ownerPurpose === actorPurpose) continue;
      const owner = metaByPurpose.get(ownerPurpose);
      for (const obs of observations) {
        if (!obs.sampleUrl) continue;
        const key = `${actorPurpose}|${obs.routePattern}|${obs.sampleUrl}`;
        if (actor.tenantLabel && owner?.tenantLabel && actor.tenantLabel !== owner.tenantLabel) {
          if (!seen.has(key)) {
            seen.add(key);
            requests.push({
              url: obs.sampleUrl,
              routePattern: obs.routePattern,
              actorPurpose,
              reason: "cross_tenant",
            });
          }
        }
        if (owner?.role === "admin" && actor.role !== "admin") {
          const adminKey = `role|${actorPurpose}|${obs.routePattern}`;
          if (!seen.has(adminKey)) {
            seen.add(adminKey);
            requests.push({
              url: obs.sampleUrl,
              routePattern: obs.routePattern,
              actorPurpose,
              reason: "role",
            });
          }
        }
      }
    }
  }

  for (const actorPurpose of purposes) {
    const actorObs = byPurpose.get(actorPurpose) ?? [];
    for (const donorPurpose of purposes) {
      if (donorPurpose === actorPurpose) continue;
      const donorObs = byPurpose.get(donorPurpose) ?? [];
      for (const actorPage of actorObs) {
        const donorPage = donorObs.find((item) => item.routePattern === actorPage.routePattern);
        if (!donorPage) continue;
        const swapped = swapUrlWithObservedIds(actorPage.sampleUrl, donorPage.sampleUrl);
        if (!swapped || swapped === actorPage.sampleUrl) continue;
        const key = `swap|${actorPurpose}|${swapped}`;
        if (seen.has(key)) continue;
        seen.add(key);
        requests.push({
          url: swapped,
          routePattern: normalizeRoute(swapped),
          actorPurpose,
          reason: "id_swap",
        });
      }
    }
  }

  return requests.slice(0, 40);
}

export const ACCESS_REVIEW_CONSENT_VERSION = "access-review-readonly-v1";

export function accessReviewReplayAllowed(input: {
  environmentKind: "staging" | "production";
  consentVersion: string | null;
}): boolean {
  if (input.environmentKind === "staging") return true;
  return input.consentVersion === ACCESS_REVIEW_CONSENT_VERSION;
}