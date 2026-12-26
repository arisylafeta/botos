import * as PiCore from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import { redactSecrets } from "@openbot/shared/run-error";
import * as Ref from "@openbot/toolkit/refusal";
import * as Tk from "@openbot/toolkit/tool";
import { scrubCommand } from "../telemetry/scrub";
import { markUntrusted } from "../untrusted-content";
import * as Auth from "./provider-auth";
import { REGISTERED_PROVIDERS } from "./providers/registry.generated";
import * as Adp from "./tool-adapter";

export { isModelObject, resolveRuntimeAuth } from "./provider-auth";
export {
  type ClientToolDef,
  type PiRuntimeTool,
  type PiToolExecutionContext,
  toTypeBoxSchema,
} from "./tool-adapter";
export const MAX_TOOL_ERROR_CHARS = 2048;
type M = Pi.Model<Pi.Api>;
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
    };
export interface PiTurnConfig {
  readonly systemPrompt: string;
  readonly model: M;
  readonly thinkingLevel?: PiCore.ThinkingLevel;
  readonly messages: readonly PiCore.AgentMessage[];
  readonly coreTools: readonly Adp.AnyToolSpec[];
  readonly deferredTools?: readonly Adp.AnyToolSpec[];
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
}

const THINKS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);
const C0 = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
export const ZERO_USAGE: Pi.Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: C0,
};
const DEF_SCOPE = Tk.brandOrgScope({
  orgId: "default",
  actorId: "system",
  role: "user",
});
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
  if (n === "max") return "xhigh";
  return n && THINKS.has(n) ? (n as PiCore.ThinkingLevel) : "off";
}
export function capToolError(raw: string, max = MAX_TOOL_ERROR_CHARS) {
  const s = redactSecrets(scrubCommand(raw));
  if (s.length <= max) return s;
  const hi = s.charCodeAt(max - 1);
  return s.slice(0, hi >= 0xd800 && hi <= 0xdbff ? max - 1 : max);
}
const redactAll = (s: string) =>
  s.length <= 16_384
    ? redactSecrets(s)
    : s.replace(/[\s\S]{1,16384}/g, redactSecrets);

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
        const m = r.error instanceof Error ? r.error.message : String(r.error);
        return {
          content: capToolError(m),
          details: r.result?.details,
          isError: true,
        };
      }
      let c = redactAll(r.result?.content ?? "");
      if (r.dataTrust === "external-untrusted")
        c = markUntrusted(c, r.toolName);
      const next = await o?.afterToolCall?.(r, c);
      return { content: next ?? c, details: r.result?.details, isError: false };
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
    if (!pend.size) return;
    const content = [
      {
        type: "text" as const,
        text: "[Tool execution was interrupted before completing.]",
      },
    ];
    for (const [toolCallId, toolName] of pend) {
      out.push({
        role: "toolResult",
        toolCallId,
        toolName,
        content,
        isError: true,
        timestamp: Date.now(),
      });
    }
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
    out.push(m);
    if (m.role === "assistant" && Array.isArray(m.content)) {
      pend = new Map();
      seen.clear();
      for (const b of m.content) {
        if (b && typeof b === "object" && b.type === "toolCall" && b.id) {
          pend.set(b.id, b.name || "tool");
        }
      }
    }
  }
  flush();
  return out;
}

export async function* runPiTurn(cfg: PiTurnConfig): AsyncIterable<TurnEvent> {
  ensurePiProvidersRegistered();
  const scope = cfg.scope ?? DEF_SCOPE;
  const q: TurnEvent[] = [];
  let done = false;
  let wake: (() => void) | undefined;
  const kick = () => {
    const fn = wake;
    wake = undefined;
    fn?.();
  };
  const push = (ev: TurnEvent) => {
    q.push(ev);
    kick();
  };
  const { tools, trust, refs } = Adp.assembleTurnTools({
    ...cfg,
    scope,
    emit: (name, value) => push({ type: "custom", name, value }),
  });
  const all = sanitizePiMessageToolPairs(cfg.messages);
  const last = all.at(-1);
  const cont = cfg.shouldContinue ?? last?.role === "toolResult";
  const seed = cont ? all : last?.role === "user" ? all.slice(0, -1) : all;
  const base: PiCore.StreamFn = cfg.streamFn ?? Pi.streamSimple;
  const cr = cfg.cacheRetention;
  const streamFn: PiCore.StreamFn = cr
    ? (m, c, o) => base(m, c, { ...o, cacheRetention: cr })
    : base;

  let agent!: PiCore.Agent;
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
    beforeToolCall: async (ctx, sig) => {
      try {
        const signal = sig ?? cfg.signal ?? new AbortController().signal;
        const toolName = ctx.toolCall.name;
        await cfg.chokepoint.beforeToolCall({
          toolName,
          toolRef: refs.get(toolName),
          args: ctx.args,
          scope,
          signal,
        });
        return undefined;
      } catch (e) {
        if (Ref.isRefusalError(e)) {
          const kind = Ref.getRefusalKind(e) ?? "denied";
          push({
            type: "tool_refused",
            toolName: ctx.toolCall.name,
            kind,
            reason: e.message,
          });
          return { block: true, reason: e.message };
        }
        const m = e instanceof Error ? e.message : String(e);
        return { block: true, reason: capToolError(m) };
      }
    },
    afterToolCall: async (ctx) => {
      const mutateActiveTools = (add: readonly PiCore.AgentTool[]) => {
        if (!add.length) return;
        const m = new Map(agent.state.tools.map((t) => [t.name, t]));
        for (const t of add) m.set(t.name, t);
        const next = [...m.values()];
        agent.state.tools = next;
        ctx.context.tools = next;
      };
      const raw = Adp.formatToolExecutionResult(ctx.result);
      const out = await cfg.chokepoint.afterToolCall({
        toolName: ctx.toolCall.name,
        dataTrust: trust.get(ctx.toolCall.name) ?? "internal-trusted",
        ...(ctx.isError ? { error: raw } : {}),
        result: { content: raw, details: ctx.result.details },
        mutateActiveTools,
      });
      const rest = ctx.result.content.filter((c) => c.type !== "text");
      const content = [{ type: "text" as const, text: out.content }, ...rest];
      const res: PiCore.AfterToolCallResult = {
        content,
        details: out.details ?? ctx.result.details,
        isError: out.isError ?? ctx.isError,
      };
      if (ctx.result.terminate) res.terminate = true;
      return res;
    },
  });
  cfg.onAgent?.(agent);
  const onAbort = () => agent.abort();
  if (cfg.signal?.aborted) agent.abort();
  else cfg.signal?.addEventListener("abort", onAbort, { once: true });
  const unsub = agent.subscribe((event) =>
    push({ type: "agent_event", event }),
  );
  const runP = (async () => {
    try {
      if (cfg.signal?.aborted) return;
      if (cont) await agent.continue();
      else if (last?.role === "user") await agent.prompt(last);
      else await agent.prompt("");
    } finally {
      unsub();
      cfg.signal?.removeEventListener("abort", onAbort);
      done = true;
      kick();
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
    await runP;
  } finally {
    agent.abort();
    unsub();
    cfg.signal?.removeEventListener("abort", onAbort);
  }
}

export const extractAssistantText = (msg: Pi.AssistantMessage) =>
  msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
