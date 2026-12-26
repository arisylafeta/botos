import * as PiCore from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import { redactSecrets } from "@openbot/shared/run-error";
import * as Ref from "@openbot/toolkit/refusal";
import * as Tk from "@openbot/toolkit/tool";
import { scrubCommand } from "../telemetry/scrub";
import { isMarkedUntrusted, markUntrusted } from "../untrusted-content";
import * as Auth from "./provider-auth";
import { REGISTERED_PROVIDERS } from "./providers/registry.generated";
import * as Adp from "./tool-adapter";
import type { ToolLoadout } from "./tool-loadout";

export { isModelObject, resolveRuntimeAuth } from "./provider-auth";
export {
  adaptRuntimeTool,
  type ClientToolDef,
  type PiRuntimeTool,
  type PiToolExecutionContext,
  toTypeBoxSchema,
} from "./tool-adapter";
export const MAX_TOOL_ERROR_CHARS = 2048;
type M = Pi.Model<Pi.Api>;
type Susp = (
  e: unknown,
  meta: { toolCallId: string; toolName: string },
) => { content?: string; fatal?: boolean } | undefined;

export interface ToolChokepoint {
  beforeToolCall(c: {
    readonly toolName: string;
    readonly toolRef?: string;
    readonly args: unknown;
    readonly scope: Tk.VerifiedOrgScope;
    readonly signal: AbortSignal;
  }): Promise<void>;
  afterToolCall(r: {
    readonly toolName: string;
    readonly dataTrust: Tk.ToolDataTrust;
    readonly result?: { content: string; details?: unknown };
    readonly error?: unknown;
    readonly mutateActiveTools?: (add: readonly PiCore.AgentTool[]) => void;
  }): Promise<{ content: string; details?: unknown; isError?: boolean }>;
}
export type TurnEvent =
  | { type: "agent_event"; event: PiCore.AgentEvent }
  | { type: "custom"; name: string; value: unknown }
  | {
      type: "tool_refused";
      toolName: string;
      kind: Ref.RefusalKind;
      reason: string;
    }
  | { type: "error"; message: string; code: string; cause?: unknown }
  | { type: "done" };
export interface PiTurnConfig {
  readonly systemPrompt: string;
  readonly model: M;
  readonly thinkingLevel?: PiCore.ThinkingLevel;
  readonly messages: readonly PiCore.AgentMessage[];
  readonly coreTools: readonly Adp.AnyToolSpec[];
  readonly deferredTools?: readonly Adp.AnyToolSpec[];
  readonly loadout?: ToolLoadout;
  readonly runtimeTools?: readonly Adp.PiRuntimeTool[];
  readonly clientTools?: readonly Adp.ClientToolDef[];
  readonly waitingToolNames?: ReadonlySet<string>;
  readonly chokepoint: ToolChokepoint;
  readonly getApiKey: () => Promise<string | undefined>;
  readonly signal?: AbortSignal;
  readonly scope?: Tk.VerifiedOrgScope;
  readonly toolContext?: Partial<Adp.RuntimeToolContext>;
  readonly sessionId?: string;
  readonly streamFn?: PiCore.StreamFn;
  readonly cacheRetention?: "short" | "long" | "none";
  readonly shouldContinue?: boolean;
  readonly onAgent?: (agent: PiCore.Agent) => void;
  readonly onClientToolYield?: () => void;
  readonly onSuspension?: Susp;
}

const THINKS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);
export const ZERO_USAGE: Pi.Usage = Adp.zeroUsage();
const DEF_SCOPE = Tk.brandOrgScope({
  orgId: "default",
  actorId: "system",
  role: "user",
});
const INT_CONTENT: Pi.TextContent[] = [
  { type: "text", text: "[Tool execution was interrupted before completing.]" },
];
let registered = false;

export function ensurePiProvidersRegistered() {
  if (registered) return;
  registered = true;
  for (const s of REGISTERED_PROVIDERS) {
    const prov = s.createApiProvider({}) as Pi.ApiProvider<Pi.Api>;
    Pi.registerApiProvider(prov, "supabots-runtime");
  }
}
export function normalizeThinkingLevel(raw?: string): PiCore.ThinkingLevel {
  const n = raw?.trim().toLowerCase();
  return n === "max"
    ? "xhigh"
    : n && THINKS.has(n)
      ? (n as PiCore.ThinkingLevel)
      : "off";
}
export const safeSliceEnd = (s: string, i: number) => {
  const e = Math.max(0, Math.min(s.length, i));
  const c = e > 0 && e < s.length ? s.charCodeAt(e - 1) : 0;
  return c >= 0xd800 && c <= 0xdbff ? e - 1 : e;
};
export const safeSliceStart = (s: string, i: number) => {
  const a = Math.max(0, Math.min(s.length, i));
  const c = a > 0 && a < s.length ? s.charCodeAt(a) : 0;
  return c >= 0xdc00 && c <= 0xdfff ? a + 1 : a;
};
export function capToolError(raw: string, max = MAX_TOOL_ERROR_CHARS): string {
  const s = redactSecrets(scrubCommand(raw));
  if (s.length <= max) return s;
  return max <= 0
    ? ""
    : max === 1
      ? "…"
      : `${s.slice(0, safeSliceEnd(s, max - 1))}…`;
}
const wrapUntrusted = (raw: string, dt: Tk.ToolDataTrust, n: string) =>
  dt !== "external-untrusted" ||
  isMarkedUntrusted(raw, n) ||
  isMarkedUntrusted(raw, "connector result")
    ? raw
    : markUntrusted(raw, n);
const isSusp = (e: unknown) =>
  e instanceof Error && e.name === "HeadlessToolSuspension";
const isAbort = (e: unknown, s?: AbortSignal) =>
  Boolean(s?.aborted) || (e instanceof Error && e.name === "AbortError");
const errCode = (e: unknown, s?: AbortSignal) => {
  const c = e && typeof e === "object" ? (e as { code?: unknown }).code : null;
  return typeof c === "string"
    ? c
    : isAbort(e, s)
      ? "ABORTED"
      : "PI_RUNTIME_ERROR";
};
const refusalText = (e: unknown) => {
  if (Ref.isCorrectedError(e)) return e.steeringText;
  const m =
    e && typeof e === "object" && "message" in e
      ? (e as { message?: unknown }).message
      : null;
  return typeof m === "string" ? m : Adp.errText(e);
};

export function createDefaultChokepoint(o?: {
  beforeToolCall?: ToolChokepoint["beforeToolCall"];
  afterToolCall?: (
    r: Parameters<ToolChokepoint["afterToolCall"]>[0],
    c: string,
  ) => Promise<string | undefined> | string | undefined;
}): ToolChokepoint {
  return {
    async beforeToolCall(c) {
      await o?.beforeToolCall?.(c);
    },
    async afterToolCall(r) {
      if (r.error !== undefined) {
        const m =
          r.error instanceof Error
            ? r.error.message
            : Adp.formatToolExecutionResult(r.error);
        return {
          content: capToolError(m || "Tool failed."),
          details: r.result?.details,
          isError: true,
        };
      }
      const c = wrapUntrusted(r.result?.content ?? "", r.dataTrust, r.toolName);
      return {
        content: (await o?.afterToolCall?.(r, c)) ?? c,
        details: r.result?.details,
        isError: false,
      };
    },
  };
}

export function sanitizePiMessageToolPairs(
  messages: readonly PiCore.AgentMessage[],
): PiCore.AgentMessage[] {
  const out: PiCore.AgentMessage[] = [];
  let pend = new Map<string, string>();
  const seen = new Set<string>();
  const flush = () => {
    const ts = Date.now();
    for (const [id, name] of pend)
      out.push({
        role: "toolResult",
        toolCallId: id,
        toolName: name,
        content: INT_CONTENT,
        isError: true,
        timestamp: ts,
      });
    pend = new Map();
    seen.clear();
  };
  for (const m of messages) {
    if (m.role === "toolResult") {
      if (!pend.has(m.toolCallId) || seen.has(m.toolCallId)) continue;
      seen.add(m.toolCallId);
      pend.delete(m.toolCallId);
      out.push(m);
      continue;
    }
    flush();
    if (
      m.role === "assistant" &&
      (m.stopReason === "aborted" || m.stopReason === "error")
    )
      continue;
    out.push(m);
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content)
        if (b && typeof b === "object" && b.type === "toolCall" && b.id)
          pend.set(b.id, b.name || "tool");
    }
  }
  flush();
  return out;
}

export async function* runPiTurn(cfg: PiTurnConfig): AsyncIterable<TurnEvent> {
  ensurePiProvidersRegistered();
  const loadout = cfg.loadout;
  const scope = cfg.scope ?? loadout?.scope ?? DEF_SCOPE;
  const ac = new AbortController();
  const onExt = () => ac.abort();
  if (cfg.signal?.aborted) ac.abort();
  else cfg.signal?.addEventListener("abort", onExt, { once: true });

  const q: TurnEvent[] = [];
  let done = false;
  let fatal: unknown = null;
  let turnIndex = -1;
  let wake: (() => void) | undefined;
  const push = (ev: TurnEvent) => {
    q.push(ev);
    const fn = wake;
    wake = undefined;
    fn?.();
  };
  const rawErr = new Map<string, unknown>();
  const onErr = (id: string, e: unknown) => rawErr.set(id, e);
  const coreTools = loadout
    ? [...loadout.coreTools, ...cfg.coreTools]
    : cfg.coreTools;
  const deferredTools = loadout
    ? [...loadout.deferredByName.values(), ...(cfg.deferredTools ?? [])]
    : cfg.deferredTools;
  const deps = {
    ...(loadout ? { loadout } : {}),
    ...(cfg.toolContext?.deps ?? {}),
  };
  const {
    tools,
    trust,
    refs,
    ctx: toolCtx,
  } = Adp.assembleTurnTools({
    ...cfg,
    coreTools,
    deferredTools,
    scope,
    toolContext: { ...cfg.toolContext, deps },
    emit: (name, value) => push({ type: "custom", name, value }),
    onErr,
  });

  const compiled = new Map<string, PiCore.AgentTool>();
  const baseNames = new Set(tools.map((t) => t.name));
  const syncLoadout = (targetCtx?: { tools?: PiCore.AgentTool[] }) => {
    if (!loadout) return;
    const active = loadout.activePromotedTools(Math.max(0, turnIndex));
    const actNames = new Set(active.map((s) => s.name));
    const next = agent.state.tools.filter(
      (t) =>
        baseNames.has(t.name) ||
        !loadout.deferredByName.has(t.name) ||
        actNames.has(t.name),
    );
    const have = new Set(next.map((t) => t.name));
    for (const spec of active) {
      if (have.has(spec.name)) continue;
      let c = compiled.get(spec.name);
      if (!c) {
        c = Adp.compileToPiTool(spec, toolCtx, onErr);
        compiled.set(spec.name, c);
      }
      next.push(c);
      have.add(spec.name);
    }
    agent.state.tools = next;
    if (targetCtx) targetCtx.tools = next;
  };

  const all = sanitizePiMessageToolPairs(cfg.messages);
  const last = all.at(-1);
  const cont = cfg.shouldContinue ?? last?.role === "toolResult";
  const seed = cont ? all : last?.role === "user" ? all.slice(0, -1) : all;
  const base: PiCore.StreamFn = cfg.streamFn ?? Pi.streamSimple;
  const cr = cfg.cacheRetention;
  const streamFn: PiCore.StreamFn = (m, c, o) => {
    if (loadout?.prune(Math.max(0, turnIndex))) syncLoadout();
    const ctx = loadout ? { ...c, tools: agent.state.tools } : c;
    return base(m, ctx, cr ? { ...o, cacheRetention: cr } : o);
  };

  let agent!: PiCore.Agent;
  const onSusp = (e: unknown, tc: { id: string; name: string }) => {
    const h = cfg.onSuspension?.(e, { toolCallId: tc.id, toolName: tc.name });
    if (h?.fatal !== false) {
      fatal = e;
      agent.abort();
    }
    return h?.content ?? "Tool execution suspended.";
  };

  agent = new PiCore.Agent({
    initialState: {
      systemPrompt: cfg.systemPrompt,
      model: cfg.model,
      thinkingLevel: cfg.thinkingLevel ?? "off",
      tools,
      messages: seed,
    },
    ...(cfg.sessionId ? { sessionId: cfg.sessionId } : {}),
    streamFn,
    onPayload: Auth.omitDisabledThinking,
    getApiKey: () => cfg.getApiKey(),
    beforeToolCall: async ({ toolCall: tc, args }, sig) => {
      const signal = sig ?? ac.signal;
      try {
        const turn = Math.max(0, turnIndex);
        if (
          loadout?.deferredByName.has(tc.name) &&
          !loadout.isAuthorizedActive(tc.name, turn)
        )
          throw new Ref.DeniedError(
            `Tool "${tc.name}" is not active in this turn's loadout.`,
          );
        await cfg.chokepoint.beforeToolCall({
          toolName: tc.name,
          toolRef: refs.get(tc.name),
          args,
          scope,
          signal,
        });
        return undefined;
      } catch (e) {
        if (isSusp(e)) return { block: true, reason: onSusp(e, tc) };
        if (isAbort(e, signal)) {
          fatal = e;
          agent.abort();
          return { block: true, reason: "Aborted" };
        }
        const reason = capToolError(refusalText(e));
        if (Ref.isRefusalError(e)) {
          const kind = Ref.getRefusalKind(e) ?? "denied";
          push({ type: "tool_refused", toolName: tc.name, kind, reason });
        }
        return { block: true, reason };
      }
    },
    afterToolCall: async ({ toolCall: tc, result, isError, context }) => {
      const thrown = rawErr.get(tc.id);
      rawErr.delete(tc.id);
      if (thrown !== undefined && isSusp(thrown)) {
        const text = onSusp(thrown, tc);
        return {
          content: [{ type: "text", text }],
          details: { suspended: true },
          isError: true,
        };
      }
      if (thrown !== undefined && isAbort(thrown, ac.signal)) {
        fatal = thrown;
        agent.abort();
        return { content: [{ type: "text", text: "Aborted" }], isError: true };
      }
      const mutateActiveTools = (add: readonly PiCore.AgentTool[]) => {
        if (!add.length) return;
        const m = new Map(agent.state.tools.map((t) => [t.name, t]));
        for (const t of add) m.set(t.name, t);
        agent.state.tools = [...m.values()];
        context.tools = agent.state.tools;
      };
      const dt = trust.get(tc.name) ?? "internal-trusted";
      const raw = Adp.formatToolExecutionResult(result);
      if (loadout && !isError) {
        const applied = loadout.applyToolResult({
          toolName: tc.name,
          content: raw,
          details: result.details,
          turnIndex: Math.max(0, turnIndex),
        });
        if (applied.changed) syncLoadout(context);
      }
      const out = await cfg.chokepoint.afterToolCall({
        toolName: tc.name,
        dataTrust: dt,
        ...(isError ? { error: thrown ?? raw } : {}),
        result: { content: raw, details: result.details },
        mutateActiveTools,
      });
      const finErr = out.isError ?? isError;
      const text = finErr
        ? capToolError(out.content)
        : wrapUntrusted(out.content, dt, tc.name);
      const rest = result.content.filter((c) => c.type !== "text");
      return {
        content: [{ type: "text" as const, text }, ...rest],
        details: out.details !== undefined ? out.details : result.details,
        isError: finErr,
        ...(result.terminate ? { terminate: true } : {}),
      };
    },
  });
  cfg.onAgent?.(agent);
  const onAbort = () => agent.abort();
  if (ac.signal.aborted) agent.abort();
  else ac.signal.addEventListener("abort", onAbort, { once: true });
  const unsub = agent.subscribe((e) => {
    if (e.type === "turn_start") turnIndex += 1;
    push({ type: "agent_event", event: e });
  });
  const detach = () => {
    unsub();
    ac.signal.removeEventListener("abort", onAbort);
    cfg.signal?.removeEventListener("abort", onExt);
  };
  const pushErr = (e: unknown) =>
    push({
      type: "error",
      message: Adp.errText(e),
      code: errCode(e, ac.signal),
      cause: e,
    });
  const runP = (async () => {
    try {
      if (ac.signal.aborted)
        return push({ type: "error", message: "Run aborted", code: "ABORTED" });
      if (cont) await agent.continue();
      else if (last?.role === "user") await agent.prompt(last);
      else await agent.prompt("");
      if (fatal !== null) pushErr(fatal);
      else if (agent.state.errorMessage) {
        const code = ac.signal.aborted ? "ABORTED" : "PI_RUNTIME_ERROR";
        push({ type: "error", message: agent.state.errorMessage, code });
      }
    } catch (e) {
      pushErr(e);
    } finally {
      detach();
      done = true;
      push({ type: "done" });
    }
  })();
  try {
    for (;;) {
      while (q.length) {
        const n = q.shift();
        if (n) yield n;
      }
      if (done) break;
      await new Promise<void>((r) => {
        wake = r;
      });
    }
  } finally {
    ac.abort();
    agent.abort();
    detach();
    await runP.catch(() => {});
  }
}

export const extractAssistantText = (msg: Pi.AssistantMessage) =>
  msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
