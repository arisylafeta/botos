/**
 * Cross-bundle unswallowable refusal taxonomy for Supabots tools and policy hooks.
 *
 * Uses `Symbol.for("supabots:refusal")` instead of `instanceof` so refusal detection
 * stays reliable across workspace packages, test harnesses, and separate bundles.
 */

export const REFUSAL_SYMBOL = Symbol.for("supabots:refusal");

export type RefusalKind = "denied" | "rejected" | "corrected";

export interface RefusalOptions {
  readonly code?: string;
  readonly cause?: unknown;
}

export class DeniedError extends Error {
  readonly [REFUSAL_SYMBOL] = "denied" as const;
  readonly kind = "denied" as const;
  readonly code: string | undefined;

  constructor(message: string, options?: RefusalOptions) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "DeniedError";
    this.code = options?.code;
  }
}

export class RejectedError extends Error {
  readonly [REFUSAL_SYMBOL] = "rejected" as const;
  readonly kind = "rejected" as const;
  readonly code: string | undefined;

  constructor(message: string, options?: RefusalOptions) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "RejectedError";
    this.code = options?.code;
  }
}

export class CorrectedError extends Error {
  readonly [REFUSAL_SYMBOL] = "corrected" as const;
  readonly kind = "corrected" as const;
  readonly steeringText: string;

  constructor(steeringText: string, options?: { readonly cause?: unknown }) {
    super(
      steeringText,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "CorrectedError";
    this.steeringText = steeringText;
  }
}

export type RefusalError = DeniedError | RejectedError | CorrectedError;

export function getRefusalKind(err: unknown): RefusalKind | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const tag: unknown = Reflect.get(err, REFUSAL_SYMBOL);
  if (tag === "denied" || tag === "rejected" || tag === "corrected") {
    return tag;
  }
  return undefined;
}

export function isRefusalError(err: unknown): err is RefusalError {
  return getRefusalKind(err) !== undefined;
}

export function isDeniedError(err: unknown): err is DeniedError {
  return getRefusalKind(err) === "denied";
}

export function isRejectedError(err: unknown): err is RejectedError {
  return getRefusalKind(err) === "rejected";
}

export function isCorrectedError(err: unknown): err is CorrectedError {
  return getRefusalKind(err) === "corrected";
}
