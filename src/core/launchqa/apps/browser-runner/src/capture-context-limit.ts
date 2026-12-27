/** Max Playwright contexts open at once per runner process (2048 MB Fly workers). */
export const PUBLIC_SCAN_MAX_CONCURRENT_CAPTURE_CONTEXTS =
  Number.parseInt(process.env.PUBLIC_SCAN_MAX_CONCURRENT_CAPTURE_CONTEXTS ?? "3", 10) || 3;

let activeContexts = 0;
const waiters: Array<() => void> = [];

function releaseCaptureContextSlot(): void {
  activeContexts = Math.max(0, activeContexts - 1);
  const next = waiters.shift();
  if (next) {
    activeContexts += 1;
    next();
  }
}

function acquireCaptureContextSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("The runner request was aborted.", "AbortError"));
  }
  if (activeContexts < PUBLIC_SCAN_MAX_CONCURRENT_CAPTURE_CONTEXTS) {
    activeContexts += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const index = waiters.indexOf(grant);
      if (index >= 0) waiters.splice(index, 1);
      reject(new DOMException("The runner request was aborted.", "AbortError"));
    };
    const grant = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    waiters.push(grant);
  });
}

export async function withCaptureContextSlot<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  await acquireCaptureContextSlot(signal);
  try {
    return await run();
  } finally {
    releaseCaptureContextSlot();
  }
}