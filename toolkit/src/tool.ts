import { z } from "zod";

export { z };

type Empty = Record<string, never>;
export type ToolInput = z.ZodObject<z.ZodRawShape>;
export type ToolAccessPreset = "read" | "write" | "destructive" | "external";
export type ToolDataTrust = "internal-trusted" | "external-untrusted";
export type ToolExecutionMode = "parallel" | "sequential";
export type SafeFetchFn = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
export interface ToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}
export type ToolResult<R = unknown> = { content: string; details?: R };
const ORG_SCOPE_BRAND = Symbol("supabots:org-scope");
export interface VerifiedOrgScope {
  readonly [ORG_SCOPE_BRAND]: true;
  readonly orgId: string;
  readonly actorId: string;
  readonly role: "admin" | "user";
}
export function brandOrgScope(
  i: Omit<VerifiedOrgScope, typeof ORG_SCOPE_BRAND>,
): VerifiedOrgScope {
  if (!i.orgId.trim() || !i.actorId.trim()) throw new Error("Invalid orgScope");
  return Object.freeze({ [ORG_SCOPE_BRAND]: true as const, ...i });
}
export interface ToolContext<D = Empty> {
  readonly scope: VerifiedOrgScope;
  readonly signal: AbortSignal;
  readonly deps: D;
  readonly safeFetch: SafeFetchFn;
  readonly emitCustomEvent?: (name: string, value: unknown) => void;
}
export interface ToolSpec<I extends ToolInput, D = Empty, R = unknown> {
  readonly name: string;
  readonly label: string;
  readonly toolset: string;
  readonly category?: string;
  readonly description: string;
  readonly promptSnippet: string;
  readonly promptGuidelines?: readonly string[];
  readonly deferred?: boolean;
  readonly deferLoading?: boolean;
  readonly access: ToolAccessPreset;
  readonly actionKind?: ActionKind;
  readonly input: I;
  execute(args: z.infer<I>, ctx: ToolContext<D>): Promise<ToolResult<R>>;
}
export interface CompiledToolSpec<I extends ToolInput, D = Empty, R = unknown>
  extends ToolSpec<I, D, R> {
  readonly deferred: boolean;
  readonly deferLoading: boolean;
  readonly annotations: ToolAnnotations;
  readonly executionMode: ToolExecutionMode;
  readonly dataTrust: ToolDataTrust;
}
const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
export function defineTool<I extends ToolInput, D = Empty, R = unknown>(
  spec: ToolSpec<I, D, R>,
): Readonly<CompiledToolSpec<I, D, R>> {
  const { name, access, promptSnippet: s, promptGuidelines: g } = spec;
  if (!NAME_RE.test(name)) throw new Error(`Invalid tool name "${name}".`);
  if (!s.trim() || s.length > 160) throw new Error(`Invalid promptSnippet.`);
  if (g && g.length > 3) throw new Error(`At most 3 promptGuidelines.`);
  if (access !== "read" && !spec.actionKind)
    throw new Error(`Tool "${name}" (${access}) requires actionKind.`);
  if (spec.input.def.catchall?._zod.def.type !== "never")
    throw new Error(`Tool "${name}" input must use .strict().`);
  const ro = access === "read";
  const ext = access === "external";
  const deferred = Boolean(spec.deferred ?? spec.deferLoading);
  return Object.freeze({
    ...spec,
    deferred,
    deferLoading: deferred,
    annotations: Object.freeze({
      readOnlyHint: ro,
      destructiveHint: access === "destructive",
      idempotentHint: ro,
      openWorldHint: ext,
    }),
    executionMode: ro ? "parallel" : "sequential",
    dataTrust: ext ? "external-untrusted" : "internal-trusted",
  });
}
