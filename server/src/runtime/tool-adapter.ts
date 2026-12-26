import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { type TextContent, type TSchema, Type } from "@mariozechner/pi-ai";
import type * as Tk from "@openbot/toolkit/tool";
import { z } from "zod";

type R = Record<string, unknown>;
export type AnyToolSpec = Tk.CompiledToolSpec<Tk.ToolInput, never, unknown>;
export interface RuntimeToolContext<D = Record<string, never>> {
  readonly scope: Tk.VerifiedOrgScope;
  readonly deps: D;
  readonly safeFetch: Tk.SafeFetchFn;
  readonly emitCustomEvent?: (name: string, value: unknown) => void;
}
export interface PiToolExecutionContext {
  toolCallId?: string;
  abortSignal?: AbortSignal;
  emitCustomEvent?: (n: string, v: unknown) => void;
}
export interface PiRuntimeTool {
  name: string;
  description: string;
  parameters: unknown;
  reads?: boolean;
  ref?: string;
  dataTrust?: Tk.ToolDataTrust;
  execute: (args: unknown, ex?: PiToolExecutionContext) => unknown;
}
export interface ClientToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export function toTypeBoxSchema(p: unknown): TSchema {
  if (!p || typeof p !== "object") return Type.Object({});
  const zFn = (p as { safeParse?: unknown }).safeParse;
  if (!("_zod" in p) && typeof zFn !== "function") return Type.Unsafe(p as R);
  try {
    return Type.Unsafe(z.toJSONSchema(p as z.ZodType) as R);
  } catch {
    return Type.Object({});
  }
}
export function formatToolExecutionResult(r: unknown): string {
  if (typeof r === "string") return r;
  if (r == null) return "";
  const c = typeof r === "object" && "content" in r ? r.content : null;
  if (Array.isArray(c)) {
    const t = c.filter((i): i is TextContent => i?.type === "text");
    if (t.length) return t.map((i) => i.text).join("\n");
  }
  try {
    return JSON.stringify(r);
  } catch {
    return String(r);
  }
}
export function toAgentToolResult(r: unknown): AgentToolResult<unknown> {
  if (
    r &&
    typeof r === "object" &&
    "content" in r &&
    Array.isArray(r.content)
  ) {
    const t = r as AgentToolResult<unknown>;
    const details = "details" in t ? t.details : t;
    const out: AgentToolResult<unknown> = { content: t.content, details };
    if (t.terminate) out.terminate = true;
    return out;
  }
  const text = formatToolExecutionResult(r);
  return { content: [{ type: "text", text }], details: r };
}
export const compileToPiTool = <I extends Tk.ToolInput, D, Res>(
  spec: Tk.CompiledToolSpec<I, D, Res>,
  ctx: RuntimeToolContext<D>,
): AgentTool => ({
  ...{ name: spec.name, label: spec.label },
  description: spec.description,
  parameters: toTypeBoxSchema(spec.input),
  execute: async (_id, params, sig) => {
    const signal = sig ?? new AbortController().signal;
    const out = await spec.execute(spec.input.parse(params), {
      ...ctx,
      signal,
    });
    return {
      content: [{ type: "text", text: out.content }],
      details: out.details,
    };
  },
});

export const assembleTurnTools = (cfg: {
  coreTools: readonly AnyToolSpec[];
  deferredTools?: readonly AnyToolSpec[];
  runtimeTools?: readonly PiRuntimeTool[];
  clientTools?: readonly ClientToolDef[];
  waitingToolNames?: ReadonlySet<string>;
  toolContext?: Partial<RuntimeToolContext>;
  onClientToolYield?: () => void;
  scope: Tk.VerifiedOrgScope;
  emit: (n: string, v: unknown) => void;
}) => {
  const wait = cfg.waitingToolNames;
  const def = new Set((cfg.deferredTools ?? []).map((t) => t.name));
  const map = new Map<string, AgentTool>();
  const trust = new Map<string, Tk.ToolDataTrust>();
  const refs = new Map<string, string>();
  const ctx: RuntimeToolContext = {
    scope: cfg.scope,
    deps: cfg.toolContext?.deps ?? {},
    safeFetch: cfg.toolContext?.safeFetch ?? fetch,
    emitCustomEvent: cfg.emit,
  };
  const add = (
    name: string,
    description: string,
    params: unknown,
    execute: AgentTool["execute"],
  ) =>
    map.set(name, {
      ...{ name, label: name },
      description,
      parameters: toTypeBoxSchema(params),
      execute,
    });
  for (const s of cfg.coreTools) {
    if (s.deferred || wait?.has(s.name) || def.has(s.name)) continue;
    map.set(s.name, compileToPiTool(s, ctx));
    trust.set(s.name, s.dataTrust);
  }
  for (const s of cfg.deferredTools ?? []) trust.set(s.name, s.dataTrust);
  for (const t of cfg.runtimeTools ?? []) {
    if (wait?.has(t.name) || def.has(t.name)) continue;
    add(t.name, t.description, t.parameters, async (id, p, sig) =>
      toAgentToolResult(
        await t.execute(p, {
          toolCallId: id,
          abortSignal: sig,
          emitCustomEvent: cfg.emit,
        }),
      ),
    );
    if (t.dataTrust) trust.set(t.name, t.dataTrust);
    if (t.ref) refs.set(t.name, t.ref);
  }
  for (const t of cfg.clientTools ?? []) {
    if (map.has(t.name) || wait?.has(t.name)) continue;
    add(t.name, t.description, t.parameters, async () => {
      cfg.onClientToolYield?.();
      return {
        content: [{ type: "text", text: "Delegated to AG-UI client." }],
        details: { delegatedToClient: true },
        terminate: true,
      };
    });
  }
  return { tools: [...map.values()], trust, refs };
};
