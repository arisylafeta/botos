import canonicalize from "canonicalize";
import { z } from "zod";

export { z };

export type ActionCardSensitivity =
  | "informational"
  | "decision"
  | "approval-gate";

export interface ActionCardSpec<
  TKind extends string,
  TPayload extends z.ZodObject<z.ZodRawShape>,
  TResolution extends z.ZodObject<z.ZodRawShape>,
> {
  readonly kind: TKind;
  readonly version: number;
  readonly label: string;
  readonly sensitivity: ActionCardSensitivity;
  readonly promptSnippet: string;
  readonly payloadSchema: TPayload;
  readonly resolutionSchema: TResolution;
  readonly summarizeForVoice: (payload: z.infer<TPayload>) => string;
  readonly summarizeForLlm: (
    payload: z.infer<TPayload>,
    resolution?: z.infer<TResolution>,
  ) => string;
}

export interface CompiledActionCardSpec<
  TKind extends string,
  TPayload extends z.ZodObject<z.ZodRawShape>,
  TResolution extends z.ZodObject<z.ZodRawShape>,
> extends ActionCardSpec<TKind, TPayload, TResolution> {
  readonly requiresActionDigest: boolean;
}

export interface ActionCardProps<
  TKind extends string,
  TPayload = Record<string, unknown>,
  TResolution = Record<string, unknown>,
> {
  readonly id: string;
  readonly kind: TKind;
  readonly version: number;
  readonly payload: TPayload;
  readonly resolution?: TResolution;
  readonly onResolve?: (resolution: TResolution) => Promise<void> | void;
}

const CARD_KIND_RE = /^[a-z][a-z0-9_]{1,47}$/;

function assertStrictSchema(
  schema: z.ZodObject<z.ZodRawShape>,
  kind: string,
  field: string,
): void {
  if (schema.def.catchall?._zod.def.type !== "never") {
    throw new Error(
      `Action card "${kind}" ${field} must use .strict() or z.strictObject().`,
    );
  }
}

export function defineActionCard<
  TKind extends string,
  TPayload extends z.ZodObject<z.ZodRawShape>,
  TResolution extends z.ZodObject<z.ZodRawShape>,
>(
  spec: ActionCardSpec<TKind, TPayload, TResolution>,
): Readonly<CompiledActionCardSpec<TKind, TPayload, TResolution>> {
  if (!CARD_KIND_RE.test(spec.kind)) {
    throw new Error(
      `Action card kind "${spec.kind}" must be snake_case (2..48 chars).`,
    );
  }
  if (!Number.isInteger(spec.version) || spec.version < 1) {
    throw new Error(
      `Action card "${spec.kind}" version must be a positive integer.`,
    );
  }
  if (!spec.label.trim()) {
    throw new Error(
      `Action card "${spec.kind}" must declare a non-empty label.`,
    );
  }
  if (!spec.promptSnippet.trim() || spec.promptSnippet.length > 160) {
    throw new Error(
      `Action card "${spec.kind}" promptSnippet must be 1..160 chars.`,
    );
  }
  assertStrictSchema(spec.payloadSchema, spec.kind, "payloadSchema");
  assertStrictSchema(spec.resolutionSchema, spec.kind, "resolutionSchema");

  return Object.freeze({
    ...spec,
    requiresActionDigest: spec.sensitivity === "approval-gate",
  });
}

/**
 * Deterministic SHA-256 TOCTOU action digest over canonical JSON `(kind, version, payload)`.
 * Uses Web Crypto so both Bun server and Vite browser bundles compute identical hex digests.
 */
export async function computeActionCardDigest(
  kind: string,
  version: number,
  payload: unknown,
): Promise<string> {
  const canonical = canonicalize({ kind, version, payload });
  if (canonical === undefined) {
    throw new Error(`Action card "${kind}" payload is not JSON-serializable.`);
  }
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
