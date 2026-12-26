import { type ArcadeFailure, ArcadeFailureError } from "./classify";
import { isArcadeApiError } from "./sdk";

const MAX_CAUSE_DEPTH = 16;

export const CATALOGUE_PAGE_SIZE = 100;
export const CATALOGUE_CONCURRENCY = 8;
export const CATALOGUE_MAX_PAGES = 1000;
export const DIRECTORY_PAGE_SIZE = 1000;
export const DIRECTORY_CONCURRENCY = 8;

export const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

export const objectRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

export function normalizeArcadeError(error: unknown): ArcadeFailure | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current === null || typeof current !== "object" || seen.has(current)) {
      return null;
    }
    seen.add(current);
    if (current instanceof ArcadeFailureError) return current.failure;
    if (isArcadeApiError(current)) {
      const body = current.error;
      const rec =
        body !== null && typeof body === "object"
          ? (body as Record<string, unknown>)
          : {};
      return {
        status: typeof current.status === "number" ? current.status : undefined,
        name: textOf(rec.name),
        message: textOf(rec.message),
      };
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

const unreadableBody = (step: string): string =>
  `Arcade answered ${step} with no body this deployment could read — an empty response, or one whose JSON is the literal null — so what it says is not known here.`;

export function requireBody<T>(step: string, answer: T): T & object {
  if (answer === null || typeof answer !== "object") {
    throw new Error(unreadableBody(step));
  }
  return answer as T & object;
}

export async function vendorCall<T>(
  step: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ArcadeFailureError) throw error;
    const failure = normalizeArcadeError(error);
    if (!failure) {
      if (error instanceof TypeError) throw new Error(unreadableBody(step));
      throw error;
    }
    throw new ArcadeFailureError(
      failure.status === undefined
        ? `Arcade did not answer ${step}, so whether it ran is not known here.`
        : `Arcade refused ${step} with HTTP ${failure.status}.`,
      failure,
    );
  }
}

function sentBody(answer: unknown): Record<string, unknown> | null {
  const page = objectRecord(answer);
  if (!page) return null;
  if ("body" in page) return objectRecord(page.body);
  return page;
}

const COUNT_TEXT = /^[0-9]+$/;

function countOf(raw: unknown): number | "unreadable" | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!COUNT_TEXT.test(text)) return "unreadable";
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) ? parsed : "unreadable";
  }
  if (typeof raw !== "number") return "unreadable";
  return Number.isSafeInteger(raw) && raw >= 0 ? raw : "unreadable";
}

function shownValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value !== null && typeof value === "object") return "an object";
  return String(value);
}

export function reportedTotalOf(
  answer: unknown,
  unreadable: (shown: string) => string,
): number | undefined {
  const raw = sentBody(answer)?.total_count;
  const count = countOf(raw);
  if (count === "unreadable") throw new Error(unreadable(shownValue(raw)));
  return count;
}

export function sentItemsOf(answer: unknown): unknown {
  return sentBody(answer)?.items;
}

const highestTotal = (
  total: number | undefined,
  reported: number | undefined,
): number | undefined =>
  reported === undefined
    ? total
    : total === undefined
      ? reported
      : Math.max(total, reported);

export type PagedListing = {
  pageSize: number;
  maxPages: number;
  page: (offset: number) => Promise<unknown>;
  malformed: string;
  unending: string;
  incomplete: (seen: number, total: number) => string;
  unreadableTotal: (shown: string) => string;
  concurrency?: number;
};

function bounded(
  limit: number,
  abandoned: () => boolean,
): <T>(run: () => Promise<T>) => Promise<T | undefined> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return <T>(run: () => Promise<T>) =>
    new Promise<T | undefined>((resolve, reject) => {
      const start = () => {
        if (abandoned()) {
          resolve(undefined);
          waiting.shift()?.();
          return;
        }
        active += 1;
        new Promise<T>((answered) => answered(run()))
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            waiting.shift()?.();
          });
      };
      if (active < limit) start();
      else waiting.push(start);
    });
}

export async function* pagedItems(
  listing: PagedListing,
): AsyncGenerator<unknown> {
  let seen = 0;
  let total: number | undefined;
  let ended = false;
  let stopped = false;
  const ahead = new Map<number, Promise<unknown>>();
  try {
    for (let index = 0; index < listing.maxPages; index += 1) {
      const fetched = ahead.get(seen);
      ahead.delete(seen);
      const answer = await (fetched ?? listing.page(seen));
      const items = sentItemsOf(answer);
      if (!Array.isArray(items)) throw new Error(listing.malformed);
      yield* items;
      seen += items.length;
      total = highestTotal(
        total,
        reportedTotalOf(answer, listing.unreadableTotal),
      );
      if (items.length < listing.pageSize) {
        ended = true;
        break;
      }
      if (
        index === 0 &&
        total !== undefined &&
        (listing.concurrency ?? 1) > 1
      ) {
        const slot = bounded(listing.concurrency ?? 1, () => stopped);
        const last = Math.min(
          Math.floor(total / listing.pageSize),
          listing.maxPages - 1,
        );
        for (let page = 1; page <= last; page += 1) {
          const offset = page * listing.pageSize;
          const pending = slot(() => listing.page(offset));
          pending.catch(() => undefined);
          ahead.set(offset, pending);
        }
      }
    }
  } finally {
    stopped = true;
  }
  if (!ended) throw new Error(listing.unending);
  if (total !== undefined && seen < total) {
    throw new Error(listing.incomplete(seen, total));
  }
}
