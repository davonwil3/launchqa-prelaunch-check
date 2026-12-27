import { randomUUID } from "node:crypto";
import {
  FINDING_RECORDING_MAX_BYTES,
  FINDING_RECORDING_MIME,
  type ExecutionRecording,
} from "../../contracts/src/recording";
import type { ExecutionRecord } from "./verifier";
import type { FindingRecord, QaState } from "./state";

export const FINDING_RECORDING_PREFIX = "lqrec:";

export type FindingRecordingBytes = {
  id: string;
  findingId: string;
  bytes: Buffer;
  executionId: string;
  confirmingRunExecutionId: string;
};

export type ClientReportRecordingBytes = {
  id: string;
  reportId: string;
  findingId: string;
  bytes: Buffer;
};

export function pickConfirmingExecutionRecord(group: ExecutionRecord[]): ExecutionRecord | null {
  const failed = group.filter((execution) => execution.outcome === "fail");
  if (failed.length < 2) return null;
  if (new Set(failed.map((execution) => execution.contextId)).size < 2) return null;
  return failed[failed.length - 1] ?? null;
}

export function readyRecordingBytes(recording: ExecutionRecording | null | undefined): Buffer | null {
  if (!recording || recording.status !== "ready") return null;
  const bytes = Buffer.from(recording.webmBase64, "base64");
  if (bytes.byteLength < 1 || bytes.byteLength > FINDING_RECORDING_MAX_BYTES) return null;
  return bytes;
}

export function attachConfirmingRecording(
  state: QaState,
  finding: FindingRecord,
  group: ExecutionRecord[],
): QaState {
  const confirming = pickConfirmingExecutionRecord(group);
  if (!confirming) return state;
  const bytes = readyRecordingBytes(confirming.recording);
  if (!bytes) return state;
  const id = randomUUID();
  const uploads = state.findingRecordingUploads ?? [];
  return {
    ...state,
    findingRecordingUploads: [
      ...uploads.filter((item) => item.findingId !== finding.id),
      {
        id,
        findingId: finding.id,
        bytes,
        executionId: confirming.id,
        confirmingRunExecutionId: confirming.id,
      },
    ],
    findings: state.findings.map((item) =>
      item.id === finding.id ? { ...item, recordingRef: `${FINDING_RECORDING_PREFIX}${id}` } : item,
    ),
  };
}

export function findingRecordingPlaybackPath(findingId: string, organizationScoped = false): string {
  return organizationScoped
    ? `/api/v1/findings/${encodeURIComponent(findingId)}/recording`
    : `/api/v1/findings/${encodeURIComponent(findingId)}/recording`;
}

export function sharedReportRecordingPath(shareToken: string, findingId: string): string {
  return `/api/v1/report-shares/${encodeURIComponent(shareToken)}/recordings/${encodeURIComponent(findingId)}`;
}

export const FINDING_RECORDING_PLAYBACK_MIME = FINDING_RECORDING_MIME;