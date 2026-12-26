/**
 * Cross-bundle unswallowable refusal taxonomy using `Symbol.for("supabots:refusal")`.
 */
export const REFUSAL_SYMBOL = Symbol.for("supabots:refusal");
export type RefusalKind = "denied" | "rejected" | "corrected";
export interface RefusalOptions {
  readonly code?: string;
  readonly cause?: unknown;
}

const causeOf = (o?: { readonly cause?: unknown }) =>
  o?.cause !== undefined ? { cause: o.cause } : undefined;

export class DeniedError extends Error {
  readonly [REFUSAL_SYMBOL] = "denied" as const;
  readonly kind = "denied" as const;
  readonly code: string | undefined;
  constructor(message: string, options?: RefusalOptions) {
    super(message, causeOf(options));
    this.name = "DeniedError";
    this.code = options?.code;
  }
}

export class RejectedError extends Error {
  readonly [REFUSAL_SYMBOL] = "rejected" as const;
  readonly kind = "rejected" as const;
  readonly code: string | undefined;
  constructor(message: string, options?: RefusalOptions) {
    super(message, causeOf(options));
    this.name = "RejectedError";
    this.code = options?.code;
  }
}

export class CorrectedError extends Error {
  readonly [REFUSAL_SYMBOL] = "corrected" as const;
  readonly kind = "corrected" as const;
  readonly steeringText: string;
  constructor(steeringText: string, options?: { readonly cause?: unknown }) {
    super(steeringText, causeOf(options));
    this.name = "CorrectedError";
    this.steeringText = steeringText;
  }
}

export type RefusalError = DeniedError | RejectedError | CorrectedError;

export function getRefusalKind(err: unknown): RefusalKind | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const tag: unknown = Reflect.get(err, REFUSAL_SYMBOL);
  return tag === "denied" || tag === "rejected" || tag === "corrected"
    ? tag
    : undefined;
}
export const isRefusalError = (err: unknown): err is RefusalError =>
  getRefusalKind(err) !== undefined;
export const isDeniedError = (err: unknown): err is DeniedError =>
  getRefusalKind(err) === "denied";
export const isRejectedError = (err: unknown): err is RejectedError =>
  getRefusalKind(err) === "rejected";
export const isCorrectedError = (err: unknown): err is CorrectedError =>
  getRefusalKind(err) === "corrected";
