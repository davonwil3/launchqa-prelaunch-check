import { execFile, spawn } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { glob as fsGlob } from "node:fs/promises";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";
import type { DslStep, Locator } from "../../../packages/contracts/src/index";
import {
  FINDING_RECORDING_MAX_BYTES,
  FINDING_RECORDING_MAX_SECONDS,
  FINDING_RECORDING_POST_FAIL_SECONDS,
  FINDING_RECORDING_PRE_FAIL_SECONDS,
  RUNNER_RECORDING_TEMP_MAX_BYTES,
} from "../../../packages/contracts/src/recording";

/** Confirm clips are stored as base64 with this character cap in scan payloads. */
export const SCAN_CAPTURE_CLIP_BASE64_MAX_CHARS = 700_000;

/** Max raw WebM bytes so base64 stays under {@link SCAN_CAPTURE_CLIP_BASE64_MAX_CHARS}. */
export const SCAN_CAPTURE_CLIP_MAX_BYTES = Math.floor((SCAN_CAPTURE_CLIP_BASE64_MAX_CHARS * 3) / 4) - 4;

export const WEBM_EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

export const SENSITIVE_MASK_STYLE = `
input[type="password"],
input[autocomplete="current-password"],
input[autocomplete="new-password"],
input[autocomplete="one-time-code"],
input[name*="password" i],
input[name*="card" i],
input[name*="cvv" i],
input[name*="ssn" i],
input[data-sensitive="true"] {
  color: transparent !important;
  -webkit-text-fill-color: transparent !important;
  background: #1a1a1a !important;
  caret-color: transparent !important;
}
`;

export async function applySensitiveMask(page: Page): Promise<void> {
  await page.addStyleTag({ content: SENSITIVE_MASK_STYLE }).catch(() => undefined);
}

function playwrightLocator(page: Page, locator: Locator) {
  if (locator.testId) return page.getByTestId(locator.testId);
  if (locator.label) return page.getByLabel(locator.label, { exact: true });
  if (locator.css) return page.locator(locator.css);
  return page.getByRole(locator.role as Parameters<Page["getByRole"]>[0], {
    name: locator.name,
    exact: true,
  });
}

export async function secretFillIsMasked(
  page: Page,
  step: Extract<DslStep, { op: "fill" }> | Extract<DslStep, { op: "fillStable" }>,
): Promise<boolean> {
  if (!step.valueRef) return true;
  const target = playwrightLocator(page, step.locator);
  const meta = await target
    .evaluate((element) => {
      const input = element instanceof HTMLInputElement ? element : element.querySelector("input");
      if (!input) return { masked: false };
      const type = (input.getAttribute("type") ?? "text").toLowerCase();
      const autocomplete = (input.getAttribute("autocomplete") ?? "").toLowerCase();
      const name = (input.getAttribute("name") ?? "").toLowerCase();
      const sensitive =
        type === "password" ||
        autocomplete === "current-password" ||
        autocomplete === "new-password" ||
        autocomplete === "one-time-code" ||
        /password|card|cvv|ssn/.test(name);
      return { masked: sensitive };
    })
    .catch(() => ({ masked: false }));
  return meta.masked;
}

export async function readFileSize(filePath: string): Promise<number> {
  const stat = await fs.stat(filePath);
  return stat.size;
}

export async function removePath(target: string): Promise<void> {
  await fs.rm(target, { force: true }).catch(() => undefined);
}

export async function createRecordingTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

const execFileAsync = promisify(execFile);

export type ResolveFfmpegBinaryDeps = {
  env?: NodeJS.ProcessEnv;
  resolvePathBinary?: () => Promise<string | null>;
  resolvePlaywrightBinary?: () => Promise<string | null>;
};

let cachedFfmpegBinary: string | null | undefined;

export function resetFfmpegBinaryCacheForTests(): void {
  cachedFfmpegBinary = undefined;
}

function warnRecording(reason: string): void {
  console.warn(`[launchqa.recording] ${reason}`);
}

async function defaultFfmpegOnPath(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" });
    const resolved = stdout.trim();
    return resolved.length > 0 ? resolved : null;
  } catch {
    return null;
  }
}

async function defaultPlaywrightBundledFfmpeg(): Promise<string | null> {
  try {
    for await (const match of fsGlob("/ms-playwright/ffmpeg-*/ffmpeg-linux")) {
      try {
        await fs.access(match, constants.X_OK);
        return match;
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function resolveFfmpegBinary(deps?: ResolveFfmpegBinaryDeps): Promise<string | null> {
  const env = deps?.env ?? process.env;
  const fromEnv = env.FFMPEG_PATH?.trim();
  if (fromEnv) return fromEnv;

  const pathBinary = await (deps?.resolvePathBinary ?? defaultFfmpegOnPath)();
  if (pathBinary) return pathBinary;

  return (deps?.resolvePlaywrightBinary ?? defaultPlaywrightBundledFfmpeg)();
}

async function getFfmpegBinary(): Promise<string | null> {
  if (cachedFfmpegBinary !== undefined) return cachedFfmpegBinary;
  cachedFfmpegBinary = await resolveFfmpegBinary();
  return cachedFfmpegBinary;
}

function formatFfmpegError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function runFfmpeg(args: string[]): Promise<void> {
  const binary = await getFfmpegBinary();
  if (!binary) {
    throw new Error("ffmpeg binary not found");
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, ["-hide_banner", "-loglevel", "error", ...args], { stdio: "ignore", timeout: 20_000, killSignal: "SIGKILL" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code ?? "unknown"}`));
    });
  });
}

export type TrimInput = {
  sourcePath: string;
  failOffsetMs: number;
  failDurationMs: number;
  runDurationMs: number;
};

export async function trimRecordingToClip(input: TrimInput): Promise<Buffer | null> {
  const preMs = FINDING_RECORDING_PRE_FAIL_SECONDS * 1000;
  const postMs = FINDING_RECORDING_POST_FAIL_SECONDS * 1000;
  let startMs = Math.max(0, input.failOffsetMs - preMs);
  let endMs = input.failOffsetMs + input.failDurationMs + postMs;
  const maxMs = FINDING_RECORDING_MAX_SECONDS * 1000;
  if (endMs - startMs > maxMs) {
    startMs = Math.max(0, endMs - maxMs);
  }
  endMs = Math.min(endMs, input.runDurationMs);
  if (endMs <= startMs + 50) return null;

  const startSec = (startMs / 1000).toFixed(3);
  const durationSec = ((endMs - startMs) / 1000).toFixed(3);
  const outPath = `${input.sourcePath}.clip.webm`;
  if (!(await getFfmpegBinary())) {
    warnRecording("trim skipped: ffmpeg binary not found (set FFMPEG_PATH, install ffmpeg on PATH, or use a Playwright image with bundled ffmpeg)");
    return null;
  }
  try {
    await runFfmpeg(["-ss", startSec, "-i", input.sourcePath, "-t", durationSec, "-c", "copy", "-y", outPath]);
  } catch (firstError) {
    try {
      await runFfmpeg([
        "-ss",
        startSec,
        "-i",
        input.sourcePath,
        "-t",
        durationSec,
        "-an",
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "600k",
        "-y",
        outPath,
      ]);
    } catch (secondError) {
      warnRecording(`trim failed: ${formatFfmpegError(secondError ?? firstError)}`);
      return null;
    }
  }
  let bytes = await fs.readFile(outPath);
  if (bytes.byteLength > FINDING_RECORDING_MAX_BYTES) {
    const smaller = `${outPath}.small.webm`;
    try {
      await runFfmpeg([
        "-i",
        outPath,
        "-an",
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "350k",
        "-y",
        smaller,
      ]);
      bytes = await fs.readFile(smaller);
      await removePath(smaller);
    } catch (error) {
      await removePath(outPath);
      warnRecording(`trim failed (re-encode for size cap): ${formatFfmpegError(error)}`);
      return null;
    }
  }
  await removePath(outPath);
  if (bytes.byteLength > FINDING_RECORDING_MAX_BYTES || bytes.byteLength < 1) return null;
  return bytes;
}

async function encodeScanTailClip(input: {
  sourcePath: string;
  outPath: string;
  maxTailSec: number;
  fromEnd: boolean;
  videoBitrate: string;
}): Promise<void> {
  const head = input.fromEnd
    ? (["-sseof", String(-input.maxTailSec)] as const)
    : ([] as const);
  await runFfmpeg([
    ...head,
    "-i",
    input.sourcePath,
    "-t",
    String(input.maxTailSec),
    "-an",
    "-c:v",
    "libvpx-vp9",
    "-b:v",
    input.videoBitrate,
    "-y",
    input.outPath,
  ]);
}

async function shrinkScanClipToCap(bytes: Buffer, outPath: string): Promise<Buffer | null> {
  if (bytes.byteLength <= SCAN_CAPTURE_CLIP_MAX_BYTES) return bytes;
  const smaller = `${outPath}.small.webm`;
  try {
    await fs.writeFile(outPath, bytes);
    await runFfmpeg(["-i", outPath, "-an", "-c:v", "libvpx-vp9", "-b:v", "250k", "-y", smaller]);
    const shrunk = await fs.readFile(smaller);
    await removePath(smaller);
    await removePath(outPath);
    if (shrunk.byteLength < 1 || shrunk.byteLength > SCAN_CAPTURE_CLIP_MAX_BYTES) return null;
    return shrunk;
  } catch {
    await removePath(outPath);
    await removePath(smaller);
    return null;
  }
}

/** Re-encode when tail trim fails or the raw file is too large for confirm payloads. */
export async function finalizeScanCaptureClip(sourcePath: string): Promise<Buffer | null> {
  if (!sourcePath) return null;
  const maxTailSec = Math.min(8, FINDING_RECORDING_MAX_SECONDS);
  const outPath = `${sourcePath}.scanclip.webm`;
  try {
    if (!(await getFfmpegBinary())) {
      warnRecording("scan clip fallback skipped: ffmpeg not found");
      return null;
    }
    for (const bitrate of ["300k", "220k", "160k"] as const) {
      try {
        await encodeScanTailClip({
          sourcePath,
          outPath,
          maxTailSec,
          fromEnd: false,
          videoBitrate: bitrate,
        });
        let bytes: Buffer = await fs.readFile(outPath);
        await removePath(outPath);
        const capped = await shrinkScanClipToCap(bytes, `${sourcePath}.cap.webm`);
        if (capped) bytes = capped;
        if (bytes.byteLength >= 4 && bytes.subarray(0, 4).equals(WEBM_EBML_MAGIC)) {
          if (bytes.byteLength <= SCAN_CAPTURE_CLIP_MAX_BYTES) return bytes;
        }
      } catch {
        await removePath(outPath);
      }
    }
    return null;
  } finally {
    await removePath(sourcePath);
  }
}

/** Tail clip for a read-only page capture (no failing step), capped for findings storage. */
export async function trimScanCaptureClip(sourcePath: string): Promise<Buffer | null> {
  const maxTailSec = Math.min(8, FINDING_RECORDING_MAX_SECONDS);
  const outPath = `${sourcePath}.scanclip.webm`;
  if (!(await getFfmpegBinary())) {
    warnRecording("scan clip trim skipped: ffmpeg binary not found (set FFMPEG_PATH, install ffmpeg on PATH, or use a Playwright image with bundled ffmpeg)");
    return finalizeScanCaptureClip(sourcePath);
  }
  let trimmed: Buffer | null = null;
  try {
    await encodeScanTailClip({
      sourcePath,
      outPath,
      maxTailSec,
      fromEnd: true,
      videoBitrate: "450k",
    });
    trimmed = await fs.readFile(outPath);
    await removePath(outPath);
  } catch (firstError) {
    warnRecording(`scan clip tail trim (sseof) failed: ${formatFfmpegError(firstError)}`);
    try {
      await encodeScanTailClip({
        sourcePath,
        outPath,
        maxTailSec,
        fromEnd: false,
        videoBitrate: "400k",
      });
      trimmed = await fs.readFile(outPath);
      await removePath(outPath);
    } catch (secondError) {
      await removePath(outPath);
      warnRecording(`scan clip trim failed: ${formatFfmpegError(secondError)}`);
      return finalizeScanCaptureClip(sourcePath);
    }
  }
  try {
    if (!trimmed || trimmed.byteLength < 1) return finalizeScanCaptureClip(sourcePath);
    let bytes = trimmed;
    if (bytes.byteLength > SCAN_CAPTURE_CLIP_MAX_BYTES || bytes.byteLength > FINDING_RECORDING_MAX_BYTES) {
      const smaller = await shrinkScanClipToCap(bytes, `${sourcePath}.cap.webm`);
      if (smaller) bytes = smaller;
    }
    await removePath(sourcePath);
    if (bytes.byteLength < 4 || !bytes.subarray(0, 4).equals(WEBM_EBML_MAGIC)) return null;
    if (bytes.byteLength > SCAN_CAPTURE_CLIP_MAX_BYTES) return null;
    return bytes;
  } catch (error) {
    warnRecording(`scan clip trim failed: ${formatFfmpegError(error)}`);
    return finalizeScanCaptureClip(sourcePath);
  }
}

export async function finalizeRawRecording(sourcePath: string | null): Promise<Buffer | null> {
  if (!sourcePath) return null;
  try {
    const size = await readFileSize(sourcePath);
    if (size > RUNNER_RECORDING_TEMP_MAX_BYTES) return null;
    const bytes = await fs.readFile(sourcePath);
    if (bytes.byteLength <= FINDING_RECORDING_MAX_SECONDS * 50_000) {
      return bytes.byteLength <= FINDING_RECORDING_MAX_BYTES ? bytes : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    await removePath(sourcePath);
  }
}