import type * as Ag from "@ag-ui/core";
import type * as PiCore from "@mariozechner/pi-agent-core";
import type * as Pi from "@mariozechner/pi-ai";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import { agMessagesToPi, getAgMessageText } from "./agui-messages";
import * as T from "./pi-turn";
import type * as Auth from "./provider-auth";
import { formatToolExecutionResult } from "./tool-adapter";

type R = Record<string, unknown>;
type Msg = Ag.Message;
type Inp = Ag.RunAgentInput & { resume?: Array<{ interruptId: string }> };
export interface AgHooks<M = Msg, I = Inp, S = unknown> {
  inline?: (m: M[], t: string) => Promise<M[]>;
  attribute?: (m: M[]) => M[];
  observe?: (run: S) => S;
  fitTools?: (
    t: readonly T.PiRuntimeTool[],
    i: I,
  ) => readonly T.PiRuntimeTool[];
  admitTools?: (n: readonly string[]) => string | undefined;
  waiting?: ReadonlySet<string>;
}
export type AgRunOpts = Omit<Auth.PiProviderAuthInput, "model"> & {
  systemPrompt?: string;
  model?: string | Pi.Model<Pi.Api>;
  thinkingLevel?: PiCore.ThinkingLevel | string;
  tools?: readonly T.PiRuntimeTool[];
  streamFn?: PiCore.StreamFn;
  chokepoint?: T.ToolChokepoint;
  resolveAuth?: (
    i: Auth.PiProviderAuthInput,
  ) => Promise<Auth.ResolvedPiRuntimeConfig>;
  signal?: AbortSignal;
  hooks?: AgHooks;
};
export interface AgHost {
  activeAgent?: PiCore.Agent;
  activeAbort?: AbortController;
  unconsumedSteers: string[];
  yielded: boolean;
}
type Sub<E> = {
  closed?: boolean;
  next?: (e: E) => void;
  complete?: () => void;
  add?: (teardown: unknown) => void;
};
type Tc = { id?: string; name?: string; s: boolean; a: boolean; e: boolean };

export const newHost = (): AgHost => ({ unconsumedSteers: [], yielded: false });
export const abortHost = (h: AgHost) => {
  h.unconsumedSteers = [];
  h.activeAbort?.abort();
  h.activeAgent?.abort();
};
export const steerHost = (h: AgHost, text: string) => {
  const t = text.trim();
  if (!t || !h.activeAgent) return false;
  h.unconsumedSteers.push(t);
  if (!h.yielded)
    h.activeAgent.steer({ role: "user", content: t, timestamp: Date.now() });
  return true;
};
export function getModelInfo(o: Pick<AgRunOpts, "provider" | "model">) {
  if (T.isModelObject(o.model))
    return { provider: o.model.provider, model: o.model.id };
  const m = typeof o.model === "string" ? o.model.trim() : undefined;
  const i = m?.indexOf("/") ?? -1;
  if (m && i > 0)
    return { provider: o.provider ?? m.slice(0, i), model: m.slice(i + 1) };
  return {
    ...(o.provider ? { provider: o.provider } : {}),
    ...(m ? { model: m } : {}),
  };
}
export const cloneOpts = <O extends object>(
  a: {
    agentId?: string;
    description?: string;
    threadId?: string;
    messages: unknown[];
    state: unknown;
    debug?: unknown;
  },
  o: O,
) => ({
  ...o,
  agentId: a.agentId,
  description: a.description,
  threadId: a.threadId,
  initialMessages: [...a.messages],
  initialState: a.state,
  debug: a.debug,
});
export const copyMw = <A extends object>(src: object, dst: A): A => {
  const mw = Reflect.get(src, "middlewares");
  if (Array.isArray(mw)) Reflect.set(dst, "middlewares", [...mw]);
  return dst;
};

export function runStream<S extends object, E>(
  shell: S,
  rawOpts: object,
  rawInput: Inp,
  host: AgHost,
  mapTool: (t: Ag.Tool) => T.ClientToolDef,
): S {
  const opts = rawOpts as AgRunOpts;
  const tools = rawInput.tools?.map(mapTool);
  return new Proxy(shell, {
    get(target, prop) {
      if (prop !== "subscribe") return Reflect.get(target, prop);
      return (
        obs?: Sub<E> | ((e: E) => void),
        _e?: unknown,
        comp?: () => void,
      ) => {
        const obsObj =
          obs && typeof obs === "object" ? (obs as Sub<E>) : undefined;
        const s: Sub<E> =
          typeof obs === "function"
            ? { next: obs, complete: comp }
            : (obsObj ?? {});
        let closed = false;
        const ac = new AbortController();
        let local: PiCore.Agent | undefined;
        host.activeAbort = ac;
        host.yielded = false;
        host.unconsumedSteers = [];
        const stop = () => {
          ac.abort();
          local?.abort();
        };
        if (opts.signal?.aborted) ac.abort();
        else opts.signal?.addEventListener("abort", stop, { once: true });
        const unsub = {
          get closed() {
            return closed;
          },
          unsubscribe() {
            if (closed) return;
            closed = true;
            stop();
            opts.signal?.removeEventListener("abort", stop);
          },
        };
        obsObj?.add?.(unsub);
        const emit = (ev: R) => {
          if (closed) return;
          s.next?.(ev as E);
          if (obsObj?.closed) unsub.unsubscribe();
        };
        const setA = (a: PiCore.Agent | undefined) => {
          local = a;
          if (a) host.activeAgent = a;
          else if (host.activeAgent === local) host.activeAgent = undefined;
        };
        void runTurn(
          opts,
          rawInput,
          tools,
          emit,
          ac.signal,
          setA,
          host,
        ).finally(() => {
          opts.signal?.removeEventListener("abort", stop);
          if (host.activeAbort === ac) host.activeAbort = undefined;
          if (!closed) {
            closed = true;
            s.complete?.();
          }
        });
        return unsub;
      };
    },
  });
}

async function runTurn(
  opts: AgRunOpts,
  input: Inp,
  cTools: T.ClientToolDef[] | undefined,
  rawEmit: (ev: R) => void,
  signal: AbortSignal,
  setAgent: (a: PiCore.Agent | undefined) => void,
  host: AgHost,
) {
  const ev = (type: string, a?: R) => rawEmit({ type, ...a });
  const hooks = opts.hooks;
  const sTools = hooks?.fitTools
    ? hooks.fitTools(opts.tools ?? [], input)
    : (opts.tools ?? []);
  const wait = hooks?.waiting ?? new Set<string>();
  const names = [
    ...new Set([
      ...(cTools ?? []).map((t) => t.name),
      ...sTools.map((t) => t.name),
    ]),
  ];
  const ref = hooks?.admitTools?.(names.filter((n) => !wait.has(n)));
  ev("RUN_STARTED", { threadId: input.threadId, runId: input.runId });
  if (ref !== undefined)
    return ev("RUN_ERROR", {
      message: ref,
      code: "OPENBOT_TOOL_LIMIT_EXCEEDED",
    });

  let msgId = `msg-${crypto.randomUUID()}`;
  let used = new Set<string>();
  let span: { k: "text" | "reas"; id: string } | null = null;
  const openTc = new Map<number, Tc>();
  const doneTc = new Set<string>();
  let err: { message: string; code: string } | null = null;
  const aRef: { cur?: PiCore.Agent } = {};

  const endSpan = (only?: "text" | "reas") => {
    if (!span || (only && span.k !== only)) return;
    const { k, id } = span;
    span = null;
    if (k === "text") return ev("TEXT_MESSAGE_END", { messageId: id });
    ev("REASONING_MESSAGE_END", { messageId: id });
    ev("REASONING_END", { messageId: id });
  };
  const useSpan = (k: "text" | "reas") => {
    if (span?.k === k) return span.id;
    endSpan();
    const id =
      k === "reas"
        ? `msg-reason-${crypto.randomUUID()}`
        : used.has(msgId)
          ? `msg-${crypto.randomUUID()}`
          : msgId;
    if (k === "text") {
      used.add(id);
      ev("TEXT_MESSAGE_START", { messageId: id, role: "assistant" });
    } else {
      ev("REASONING_START", { messageId: id });
      ev("REASONING_MESSAGE_START", { messageId: id, role: "reasoning" });
    }
    span = { k, id };
    return id;
  };
  const endAll = () => {
    endSpan();
    for (const t of openTc.values())
      if (t.s && !t.e && t.id) {
        ev("TOOL_CALL_END", { toolCallId: t.id });
        t.e = true;
      }
    openTc.clear();
  };
  const track = (
    idx: number,
    p: Pi.AssistantMessage,
    eid?: string,
    ename?: string,
  ) => {
    const t = openTc.get(idx) ?? { s: false, a: false, e: false };
    openTc.set(idx, t);
    const b = p.content[idx];
    const tc = b?.type === "toolCall" ? b : undefined;
    t.id = eid ?? tc?.id ?? t.id;
    t.name = ename ?? tc?.name ?? t.name;
    if (!t.s && t.id && t.name) {
      endSpan();
      ev("TOOL_CALL_START", {
        toolCallId: t.id,
        toolCallName: t.name,
        parentMessageId: msgId,
      });
      t.s = true;
      doneTc.add(t.id);
    }
    return t;
  };
  const failMsg = (m: Pi.AssistantMessage, code: string, fb: string) => {
    if (m.stopReason !== "error" && m.stopReason !== "aborted") return;
    const ab = m.stopReason === "aborted";
    err ??= {
      message: m.errorMessage || (ab ? "Run aborted" : fb),
      code: ab ? "ABORTED" : code,
    };
  };

  try {
    if (signal.aborted) {
      err = { message: "Run aborted", code: "ABORTED" };
      return;
    }
    const auth = await T.resolveRuntimeAuth(opts);
    const ans = new Set((input.resume ?? []).map((r) => r.interruptId));
    let hist = sanitizeSeededHistory(
      input.messages as Parameters<typeof sanitizeSeededHistory>[0],
      ans,
    ) as Msg[];
    if (hooks?.inline) hist = await hooks.inline(hist, input.threadId);
    if (hooks?.attribute) hist = hooks.attribute(hist);
    if (signal.aborted) {
      err = { message: "Run aborted", code: "ABORTED" };
      return;
    }
    const sys = [
      opts.systemPrompt?.trim(),
      ...hist
        .filter((m) => m.role === "system" || m.role === "developer")
        .map((m) => getAgMessageText(m.content).trim()),
    ].filter((x): x is string => Boolean(x));
    if (input.context?.length)
      sys.push(
        `<context>\n${input.context.map((c) => `- ${c.description}: ${c.value}`).join("\n")}\n</context>`,
      );
    const sNames = new Set(sTools.map((t) => t.name));
    const cNames = new Set(
      (cTools ?? []).filter((t) => !sNames.has(t.name)).map((t) => t.name),
    );

    const iter = T.runPiTurn({
      systemPrompt: sys.join("\n\n"),
      model: auth.model,
      thinkingLevel: T.normalizeThinkingLevel(opts.thinkingLevel),
      messages: agMessagesToPi(hist, auth.model),
      coreTools: [],
      runtimeTools: sTools,
      clientTools: cTools ?? [],
      waitingToolNames: hooks?.waiting,
      chokepoint: opts.chokepoint ?? T.createDefaultChokepoint(),
      getApiKey: auth.getApiKey,
      signal,
      sessionId: input.threadId,
      streamFn: opts.streamFn,
      onAgent: (a) => {
        aRef.cur = a;
        setAgent(a);
      },
      onClientToolYield: () => {
        host.yielded = true;
        aRef.cur?.clearSteeringQueue();
      },
    });
    for await (const item of iter) {
      if (item.type === "custom") {
        ev("CUSTOM", { name: item.name, value: item.value });
        continue;
      }
      if (item.type === "error") {
        err ??= { message: item.message, code: item.code };
        continue;
      }
      if (item.type !== "agent_event") continue;
      const e = item.event;
      if (e.type === "message_start") {
        if (e.message.role === "user") {
          const i = host.unconsumedSteers.indexOf(
            getAgMessageText(e.message.content).trim(),
          );
          if (i !== -1) host.unconsumedSteers.splice(i, 1);
        } else if (e.message.role === "assistant") {
          endAll();
          msgId = `msg-${crypto.randomUUID()}`;
          used = new Set();
        }
      } else if (e.type === "message_update") {
        const s = e.assistantMessageEvent;
        const k = s.type.startsWith("thinking") ? "reas" : "text";
        if (s.type === "thinking_start" || s.type === "text_start") useSpan(k);
        else if (
          (s.type === "thinking_delta" || s.type === "text_delta") &&
          s.delta
        )
          ev(
            k === "reas" ? "REASONING_MESSAGE_CONTENT" : "TEXT_MESSAGE_CONTENT",
            { messageId: useSpan(k), delta: s.delta },
          );
        else if (s.type === "thinking_end" || s.type === "text_end") endSpan(k);
        else if (s.type === "toolcall_start") track(s.contentIndex, s.partial);
        else if (s.type === "toolcall_delta") {
          const t = track(s.contentIndex, s.partial);
          if (t.id && s.delta) {
            ev("TOOL_CALL_ARGS", { toolCallId: t.id, delta: s.delta });
            t.a = true;
          }
        } else if (s.type === "toolcall_end") {
          const t = track(
            s.contentIndex,
            s.partial,
            s.toolCall.id,
            s.toolCall.name,
          );
          if (t.id && !t.a) {
            ev("TOOL_CALL_ARGS", {
              toolCallId: t.id,
              delta: JSON.stringify(s.toolCall.arguments ?? {}),
            });
            t.a = true;
          }
          if (t.id && !t.e) {
            ev("TOOL_CALL_END", { toolCallId: t.id });
            t.e = true;
          }
        } else if (s.type === "error") {
          const ab = s.reason === "aborted";
          err = {
            message:
              s.error.errorMessage ||
              (ab ? "Run aborted" : "Model stream error"),
            code: ab ? "ABORTED" : "PI_STREAM_ERROR",
          };
        }
      } else if (
        e.type === "tool_execution_start" &&
        !doneTc.has(e.toolCallId)
      ) {
        endSpan();
        ev("TOOL_CALL_START", {
          toolCallId: e.toolCallId,
          toolCallName: e.toolName,
          parentMessageId: msgId,
        });
        ev("TOOL_CALL_ARGS", {
          toolCallId: e.toolCallId,
          delta: JSON.stringify(e.args ?? {}),
        });
        ev("TOOL_CALL_END", { toolCallId: e.toolCallId });
        doneTc.add(e.toolCallId);
      } else if (e.type === "tool_execution_end" && !cNames.has(e.toolName)) {
        ev("TOOL_CALL_RESULT", {
          messageId: `msg-tool-${crypto.randomUUID()}`,
          toolCallId: e.toolCallId,
          content: formatToolExecutionResult(e.result),
          role: "tool",
        });
      } else if (e.type === "turn_end") {
        endAll();
        if (e.message.role === "assistant")
          failMsg(e.message, "PI_TURN_ERROR", "Model turn failed");
      } else if (e.type === "agent_end") {
        endAll();
        for (const m of e.messages)
          if (m.role === "assistant")
            failMsg(m, "PI_RUNTIME_ERROR", "Agent run failed");
      }
    }
    if (aRef.cur?.state.errorMessage && !err)
      err = {
        message: aRef.cur.state.errorMessage,
        code: signal.aborted ? "ABORTED" : "PI_RUNTIME_ERROR",
      };
  } catch (e) {
    const ab =
      signal.aborted || (e instanceof Error && e.name === "AbortError");
    const c =
      e &&
      typeof e === "object" &&
      typeof (e as { code?: unknown }).code === "string"
        ? (e as { code: string }).code
        : ab
          ? "ABORTED"
          : "PI_RUNTIME_ERROR";
    err = { message: e instanceof Error ? e.message : String(e), code: c };
  } finally {
    endAll();
    setAgent(undefined);
    if (err || signal.aborted)
      ev("RUN_ERROR", {
        message: err?.message ?? "Run aborted",
        code: err?.code ?? "ABORTED",
      });
    else ev("RUN_FINISHED", { threadId: input.threadId, runId: input.runId });
  }
}
