export type AppMapScanStatus =
  | "running"
  | "paused_budget"
  | "completed"
  | "failed"
  | "blocked_sign_in"
  | "cancelled";

export type FindingLifecycle = "new" | "still_open" | "fixed" | "reopened";

export type AppMapScanRecord = {
  scanId: string;
  organizationId: string;
  environmentId: string;
  applicationId: string | null;
  environmentKind: "staging" | "production";
  status: AppMapScanStatus;
  budgetSeconds: number;
  browserSecondsUsed: number;
  checkpoint: AppMapCheckpoint;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type AppMapLaneProgress = {
  captured: number;
  analyzed: number;
};

export type AppMapCheckpoint = {
  visitedRoutePatterns: string[];
  frontier: string[];
  pagesChecked: number;
  lastBatchAt: string | null;
  lanes?: {
    functional: AppMapLaneProgress;
    security: AppMapLaneProgress;
    ux: AppMapLaneProgress;
  };
  integrationRunId?: string | null;
  denyFragments?: string[];
  seedUrls?: string[];
  quickCheck?: {
    deploymentId: string;
    method: "repo" | "fingerprint" | "must_work_only";
    pageCap: number;
    mustWorkPaths?: string[];
    mustWorkAttempts?: Record<string, number>;
  };
  accountWalk?: {
    purposes: string[];
    index: number;
  };
  watchPass?: {
    environmentId: string;
    pageCap: number;
    linkCap?: number;
    mode: "smoke" | "explore";
    journeysQueued: boolean;
    capturesThisPass?: number;
    pagesReusedThisPass?: number;
    linkChecksUsed?: number;
  };
  /** Bounded read-only bootstrap crawl (POST /discover or first public scan follow-up). */
  discoveryBootstrap?: {
    pageCap: number;
    sourcePublicScanId?: string | null;
  };
};

export type AppMapPageRecord = {
  environmentId: string;
  routePattern: string;
  sampleUrl: string;
  title: string;
  pageStatus: number | null;
  contentFingerprint: string;
  contentStatus: "unchanged" | "changed" | "first_seen";
  responseEtag: string;
  responseLastModified: string;
  lastCheckedAt: string | null;
  lastScanId: string | null;
};

export type AppMapFindingRecord = {
  fingerprint: string;
  kind: string;
  routePattern: string;
  ruleId: string;
  viewport: string | null;
  message: string;
  lifecycle: FindingLifecycle;
  firstSeenAt: string;
  lastSeenAt: string;
  lastScanId: string | null;
};

export type AppMapPageLinkRecord = {
  fromRoutePattern: string;
  toRoutePattern: string;
  label: string;
};

export type AppMapPageActionRecord = {
  routePattern: string;
  kind: "form" | "button" | "link";
  label: string;
};

export type AppMapScreenshotRecord = {
  id: string;
  scanId: string;
  routePattern: string;
  viewport: string;
  retentionExpiresAt: string;
};