import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import type * as Tk from "@openbot/toolkit/tool";
import { z } from "zod";

type R = Record<string, unknown>;
type ErrHook = (toolCallId: string, error: unknown) => void;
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

const Z = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const zeroUsage = (): Pi.Usage => ({
  ...Z,
  totalTokens: 0,
  cost: { ...Z, total: 0 },
});
export const emptyAssistant = (
  m: Pi.Model<Pi.Api>,
  stopReason: Pi.StopReason = "stop",
): Pi.AssistantMessage => ({
  role: "assistant",
  content: [],
  api: m.api,
  provider: m.provider,
  model: m.id,
  usage: zeroUsage(),
  stopReason,
  timestamp: Date.now(),
});
export const errText = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === "string" ? e : String(e);

export function toTypeBoxSchema(p: unknown): Pi.TSchema {
  if (!p || typeof p !== "object") return Pi.Type.Object({});
  const zFn = (p as { safeParse?: unknown }).safeParse;
  if (!("_zod" in p) && typeof zFn !== "function")
    return Pi.Type.Unsafe(p as R);
  try {
    return Pi.Type.Unsafe(z.toJSONSchema(p as z.ZodType) as R);
  } catch {
    return Pi.Type.Object({});
  }
}

export function formatToolExecutionResult(r: unknown): string {
  if (typeof r === "string") return r;
  if (r == null) return "";
  const c = typeof r === "object" && "content" in r ? r.content : null;
  if (Array.isArray(c)) {
    const t = c.filter((i): i is Pi.TextContent => i?.type === "text");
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
    const out: AgentToolResult<unknown> = {
      content: t.content,
      details: "details" in t ? t.details : t,
    };
    if (t.terminate) out.terminate = true;
    return out;
  }
  const text = formatToolExecutionResult(r);
  return { content: [{ type: "text", text }], details: r };
}

const mk = (
  name: string,
  label: string,
  description: string,
  ps: unknown,
  fn: AgentTool["execute"],
  onErr?: ErrHook,
): AgentTool => ({
  ...{ name, label },
  description,
  parameters: toTypeBoxSchema(ps),
  execute: async (id, p, sig, onUpdate) => {
    try {
      return await fn(id, p, sig, onUpdate);
    } catch (e) {
      onErr?.(id, e);
      throw e;
    }
  },
});

export const compileToPiTool = <I extends Tk.ToolInput, D, Res>(
  s: Tk.CompiledToolSpec<I, D, Res>,
  ctx: RuntimeToolContext<D>,
  onErr?: ErrHook,
): AgentTool =>
  mk(
    s.name,
    s.label,
    s.description,
    s.input,
    async (_id, p, sig) => {
      const signal = sig ?? new AbortController().signal;
      const out = await s.execute(s.input.parse(p ?? {}), { ...ctx, signal });
      return {
        content: [{ type: "text", text: out.content }],
        details: out.details,
      };
    },
    onErr,
  );

export const adaptRuntimeTool = (
  t: PiRuntimeTool,
  emit?: (n: string, v: unknown) => void,
  onErr?: ErrHook,
): AgentTool =>
  mk(
    t.name,
    t.name,
    t.description,
    t.parameters,
    async (id, p, sig) =>
      toAgentToolResult(
        await t.execute(p, {
          toolCallId: id,
          abortSignal: sig,
          emitCustomEvent: emit,
        }),
      ),
    onErr,
  );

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
  onErr?: ErrHook;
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
  for (const s of cfg.coreTools) {
    trust.set(s.name, s.dataTrust);
    if (!s.deferred && !wait?.has(s.name) && !def.has(s.name))
      map.set(s.name, compileToPiTool(s, ctx, cfg.onErr));
  }
  for (const s of cfg.deferredTools ?? []) trust.set(s.name, s.dataTrust);
  for (const t of cfg.runtimeTools ?? []) {
    if (t.dataTrust) trust.set(t.name, t.dataTrust);
    if (t.ref) refs.set(t.name, t.ref);
    if (!wait?.has(t.name) && !def.has(t.name))
      map.set(t.name, adaptRuntimeTool(t, cfg.emit, cfg.onErr));
  }
  for (const t of cfg.clientTools ?? []) {
    if (map.has(t.name) || wait?.has(t.name)) continue;
    map.set(
      t.name,
      mk(t.name, t.name, t.description, t.parameters, async () => {
        cfg.onClientToolYield?.();
        return {
          content: [{ type: "text", text: "Delegated to AG-UI client." }],
          details: { delegatedToClient: true },
          terminate: true,
        };
      }),
    );
  }
  return { tools: [...map.values()], trust, refs };
};
