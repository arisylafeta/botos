export const INTELLIGENCE_STARTUP_WINDOW_MS = 10 * 60_000;
const FIRST_DELAY_MS = 2_000;
const MAX_DELAY_MS = 15_000;

export type StartupClock = {
  windowMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

export async function askWhileIntelligenceStarts<T>(
  ask: () => Promise<T>,
  starting: (answer: T) => boolean,
  options: StartupClock & { onWaiting?: (answer: T) => void } = {},
): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepUnref;
  const deadline = now() + (options.windowMs ?? INTELLIGENCE_STARTUP_WINDOW_MS);
  let delay = FIRST_DELAY_MS;
  let answer = await ask();
  let waiting = false;
  while (starting(answer) && now() < deadline) {
    if (!waiting) {
      waiting = true;
      options.onWaiting?.(answer);
    }
    await sleep(Math.min(delay, Math.max(0, deadline - now())));
    delay = Math.min(delay * 2, MAX_DELAY_MS);
    answer = await ask();
  }
  return answer;
}

export function transientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}
