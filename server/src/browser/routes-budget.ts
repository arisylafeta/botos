import { AsyncLocalStorage } from "node:async_hooks";
import {
  type BrowserNarrationRequest,
  type BrowserWindow,
  browserApiPaths,
  browserNarrationRequestSchema,
} from "@openbot/shared/openbot-browser";
import { RECORDER_ACTIVITY_STALE_MS } from "@openbot/shared/recorder-api";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { RecorderExtensionDeps } from "../recorder/wiring";

export const OPENBOT_BROWSER_LABEL = "Supabots browser";

export type BrowserComputers = {
  shows: BrowserWindow;
  locate(computerId: string): Promise<string>;
  tokenFor(computerId: string): string | undefined;
  running(computerId: string): Promise<boolean>;
};

export type BrowserRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  computers?: BrowserComputers;
  note?: string;
  recorder: Pick<
    RecorderExtensionDeps,
    "connections" | "user" | "sealOrganizationSession" | "onConnected"
  >;
  openbotUrl: (requestOrigin: string | undefined) => string | null;
  auditStore?: AuditStore;
  fetchImpl?: typeof fetch;
  callTimeoutMs?: number;
  budgetMs?: { open?: number; call?: number };
  singleUser?: boolean;
  storeIds?: { chrome?: string; edge?: string };
};

export const ACTIVITY_STALE_MS = RECORDER_ACTIVITY_STALE_MS;
const BODY_LIMIT_BYTES = 16 * 1024;
export const OPEN_TIMEOUT_MS = 90_000;
export const CALL_TIMEOUT_MS = 45_000;
export const STATE_TIMEOUT_MS = 8_000;
export const OPEN_BUDGET_MS = 150_000;
export const CALL_BUDGET_MS = CALL_TIMEOUT_MS + 15_000;
const ANSWER_MARGIN_MS = 7_000;
export const CLEAR_TIMEOUT_MS = 60_000;
export const DEV_ACTOR_EMAIL = "dev@openbot.local";
export const DISCONNECT_TIMEOUT_MS = 5_000;

const NARRATION_AHEAD_MS = 2 * 60_000;
const NARRATION_BEHIND_MS = 10 * 60_000;

export const BROWSER_SENTENCES = {
  unavailable: "This Supabots cannot open a browser for you.",
  notSetUp:
    "Your browser can't open right now. Ask an admin to check Supabots' setup.",
  notSetUpSingleUser:
    "Your browser can't open right now. Quit Supabots, open it again, and try once more.",
  tooMany:
    "Too many connection codes were asked for at once. Wait a few minutes and try again.",
  notConnected: "Your browser could not be connected. Try again.",
  noPerson: "This person could not be found. Try again.",
  unreachable: "Your browser could not be reached. Try again.",
  slow: "Your browser is taking too long to answer. The page may still be loading.",
  unclear: "Your browser opened but did not say how. Try again.",
  notAnswering:
    "Your browser isn't answering. If it doesn't come back soon, ask an admin for help.",
  notAnsweringSingleUser:
    "Your browser isn't answering. If it doesn't come back soon, quit Supabots and open it again.",
  notWeb: "Only web addresses open here.",
  clearedNotFinished:
    "Your browser was cleared, but Supabots couldn't finish. Clear it again.",
  phraseTimes:
    "That phrase's times do not fit the recording, so it was not added.",
} as const;

export const BROWSER_NO_ADDRESS =
  "This Supabots has no address a person's browser can reach it at, so the Recorder in it cannot be connected. Set SUPABOTS_PUBLIC_URL to this Supabots' https address.";

export function requestSecondsFor(budgetMs: number): number {
  return Math.ceil((budgetMs + STATE_TIMEOUT_MS + ANSWER_MARGIN_MS) / 1000);
}

export function browserRequestSeconds(pathname: string): number | undefined {
  const budget =
    pathname === browserApiPaths.open ||
    pathname === browserApiPaths.recording ||
    pathname === browserApiPaths.clear
      ? OPEN_BUDGET_MS
      : pathname.startsWith(`${browserApiPaths.state}/`)
        ? CALL_BUDGET_MS
        : undefined;
  return budget === undefined ? undefined : requestSecondsFor(budget);
}

export class BrowserCallError extends Error {
  readonly status: 502 | 504;
  constructor(message: string, status: 502 | 504 = 502) {
    super(message);
    this.status = status;
  }
}

const answerBy = new AsyncLocalStorage<number>();

export const withBudget =
  (ms: number): MiddlewareHandler =>
  (_context, next) =>
    answerBy.run(Date.now() + ms, next);

export function budgetLeft(): number {
  const by = answerBy.getStore();
  return by === undefined ? Number.POSITIVE_INFINITY : by - Date.now();
}

export async function inBudget<T>(
  work: Promise<T>,
  path: string,
  slow: string = BROWSER_SENTENCES.slow,
): Promise<T> {
  const left = budgetLeft();
  if (!Number.isFinite(left)) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        console.warn(
          JSON.stringify({ type: "browser-computer-slow", path, budget: true }),
        );
        reject(new BrowserCallError(slow, 504));
      },
      Math.max(0, left),
    );
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function onServerClock(
  request: BrowserNarrationRequest,
  arrival: number,
): BrowserNarrationRequest | null {
  const shift = (time: number) => time + (arrival - request.sentAt);
  const fits = (time: number) =>
    time <= arrival + NARRATION_AHEAD_MS &&
    time >= arrival - NARRATION_BEHIND_MS;
  if ("text" in request) {
    const startedAt = shift(request.startedAt);
    const endedAt = shift(request.endedAt);
    return fits(startedAt) && fits(endedAt)
      ? { text: request.text, startedAt, endedAt, sentAt: arrival }
      : null;
  }
  if (!request.speaking) return { speaking: false, sentAt: arrival };
  const since = shift(request.since);
  return fits(since) ? { speaking: true, since, sentAt: arrival } : null;
}

const arrivals = new WeakMap<Request, number>();

export const stampNarrationArrival: MiddlewareHandler = async (
  context,
  next,
) => {
  arrivals.set(context.req.raw, Date.now());
  await next();
};

export async function narrationOnServerClock(
  request: Request,
): Promise<
  | { ok: true; narration: BrowserNarrationRequest }
  | { ok: false; error: string }
> {
  const arrival = arrivals.get(request) ?? Date.now();
  const body = browserNarrationRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  const data = body.success ? body.data : null;
  if (!data || ("text" in data && data.endedAt < data.startedAt))
    return { ok: false, error: "That phrase was not complete." };
  const corrected = onServerClock(data, arrival);
  return corrected
    ? { ok: true, narration: corrected }
    : { ok: false, error: BROWSER_SENTENCES.phraseTimes };
}

export const jsonOnly: MiddlewareHandler = async (context, next) => {
  if (!context.req.header("content-type")?.startsWith("application/json")) {
    return context.json({ error: "Send the request as JSON." }, 415);
  }
  await next();
};

export const smallBody = bodyLimit({
  maxSize: BODY_LIMIT_BYTES,
  onError: (context) =>
    context.json({ error: "That request is too large." }, 413),
});

/** Allows only http/https URLs or schemeless hosts (blocks file:, chrome:, javascript:, data:). */
export function isWebAddress(input: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(input.trim())?.[1];
  return (
    scheme === undefined || ["http", "https"].includes(scheme.toLowerCase())
  );
}

export async function parsed<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.infer<T> | null> {
  const body = schema.safeParse(await request.json().catch(() => null));
  return body.success ? body.data : null;
}
