/** Max stored clip size per confirmed finding (bytes). */
export const FINDING_RECORDING_MAX_BYTES = 5_000_000;

/** Max temporary raw video per run on the runner (bytes). */
export const RUNNER_RECORDING_TEMP_MAX_BYTES = 200_000_000;

/** Hard cap on trimmed clip length (seconds). */
export const FINDING_RECORDING_MAX_SECONDS = 30;

export const FINDING_RECORDING_PRE_FAIL_SECONDS = 3;
export const FINDING_RECORDING_POST_FAIL_SECONDS = 2;

export const FINDING_RECORDING_MIME = "video/webm";

export type ExecutionRecording =
  | {
      status: "ready";
      webmBase64: string;
      bytes: number;
      posterStepSequence: number | null;
      durationMs: number;
    }
  | {
      status: "discarded";
      reason: string;
    };