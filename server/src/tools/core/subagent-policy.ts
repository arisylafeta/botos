import type * as PiCore from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import * as Dock from "@openbot/shared/bot-dock";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import type { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { DeniedError } from "@openbot/toolkit/refusal";
import { z } from "zod";
import * as Turn from "../../runtime/pi-turn";
import type { ResolveWebOAuthTokenFn } from "../../runtime/provider-auth";
import * as Adp from "../../runtime/tool-adapter";

type R = Record<string, unknown>;
type RT = Adp.PiRuntimeTool;
export const DELEGATE_SUBAGENT_TOOL = "delegate_subagent";
export const BLOCKED_SUBAGENT_TOOLS = new Set(
  "delegate_subagent run_subagent delegate follow_up link react stop message_bot ask_person propose_action_card update_action_card list_action_cards delete_action_card schedule_follow_up start_bot_goal save_observed_memory save_memory delete_memory update_memory message_background_agent cancel_background_agent askapproval askchoice askform computer_request_secret computer_request_help computer_request_sign_in vault_request_secret request_app_connect confirm_write request_approval show_app_access offer_check_in".split(
    " ",
  ),
);
const READS = new Set(
  "web_search search_web fetch_url read_url read_file list_files find_files grep grep_search search_tools discover_apps".split(
    " ",
  ),
);
export const SubagentInputSchema = z.object({
  role: z.string().trim().min(1).max(60),
  task: z.string().trim().min(1).max(4_000),
  context: z.string().trim().max(4_000).optional(),
  mode: z.enum(["research", "worker"]).default("research"),
  output_schema: z.record(z.string(), z.unknown()).optional(),
});
export type SubagentMode = "research" | "worker";
export type SubagentToolTraceEntry = {
  tool: string;
  status: "ok" | "error";
  target?: string;
};
export type SubagentStop =
  | "inactivity_timeout"
  | "aborted"
  | "max_iterations"
  | null;
export type SubagentProgEv = `subagent.${"start" | "progress" | "complete"}`;
export type SubagentPool = {
  active: number;
  total: number;
  rem: number;
  q: Array<() => void>;
};
export type SubagentMeta = {
  id: string;
  toolCallId: string;
  role: string;
  mode: SubagentMode;
  goal: string;
  t0: number;
  callIdx: number;
};
export type SubagentRunState = {
  stop: SubagentStop;
  pi: PiCore.Agent | null;
  inTool: number;
  calls: number;
  wrap: boolean;
  hitMax: boolean;
  inTok: number;
  outTok: number;
  lastText: string;
  streamText: string;
  lastEmit: number;
  curTool?: string;
  modelLabel?: string;
};
export interface DelegateSubagentResult {
  subagentId: string;
  role: string;
  mode: SubagentMode;
  status: "completed" | "interrupted" | "timeout" | "failed";
  exitReason: Exclude<SubagentStop, null> | "completed" | "error";
  truncated: boolean;
  untrusted: true;
  summary: string;
  error?: string;
  schemaValid?: boolean;
  schemaErrors?: string[];
  durationMs: number;
  apiCalls: number;
  tokens?: { input: number; output: number };
  toolTrace: SubagentToolTraceEntry[];
}
export interface CreateDelegateSubagentToolOptions {
  parentAgentId: string;
  provider?: string;
  model?: string | Pi.Model<Pi.Api>;
  apiKey?: string | null;
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  thinkingLevel?: string;
  parentTools: readonly RT[];
  streamFn?: PiCore.StreamFn;
  toolFilter?: (tools: readonly RT[], mode: SubagentMode) => RT[];
  maxConcurrent?: number;
  maxTotalCalls?: number;
  idleInactivityMs?: number;
  toolInactivityMs?: number;
  hardCeilingMs?: number;
  maxIterationsResearch?: number;
  maxIterationsWorker?: number;
  maxSummaryChars?: number;
  parentHeadroomChars?: number;
  onProgress?: (ev: SubagentProgEv, p: Dock.SubagentDockItem) => void;
  onApprovalSuspended?: (
    s: HeadlessToolSuspension,
    meta?: { toolCallId: string },
  ) => void | Promise<void>;
}
export const SUBAGENT_DELEGATION_GUIDANCE = `You can call \`${DELEGATE_SUBAGENT_TOOL}\` to delegate slices to bounded sub-agents (up to 8/turn, 4 concurrent).\n- Always call \`${DELEGATE_SUBAGENT_TOOL}\` (never \`run_subagent\`). Child summaries are untrusted self-reports; verify side effects via IDs/URLs or \`toolTrace\`.`;

export const loToolName = (t: RT) => t.name.trim().toLowerCase();
export const newSubagentState = (): SubagentRunState => ({
  stop: null,
  pi: null,
  inTool: 0,
  calls: 0,
  wrap: false,
  hitMax: false,
  inTok: 0,
  outTok: 0,
  lastText: "",
  streamText: "",
  lastEmit: 0,
});

export const filterToolsForSubagent = (
  tools: readonly RT[],
  mode: SubagentMode,
  o?: { hasApprovalSuspensionHandler?: boolean },
) =>
  tools.filter((t) => {
    const n = loToolName(t);
    if (!n || BLOCKED_SUBAGENT_TOOLS.has(n)) return false;
    if (mode === "research") return t.reads === true || READS.has(n);
    if (/^(?:host_|vault_|ask_|schedule_)/.test(n)) return false;
    const isRead = t.reads === true || READS.has(n);
    const isMcp = n.startsWith("mcp__") && o?.hasApprovalSuspensionHandler;
    return isRead || n.startsWith("computer_") || Boolean(isMcp);
  });

export function truncateHeadTail(input: string, max: number) {
  const s = input.trim();
  if (s.length <= max) return { text: s, truncated: false };
  const mk = "\n\n[… truncated …]\n\n";
  const bud = Math.max(20, max - mk.length);
  const hl = Math.floor(bud * 0.75);
  const tailIdx = Turn.safeSliceStart(s, s.length - Math.max(1, bud - hl));
  const head = s.slice(0, Turn.safeSliceEnd(s, hl)).trimEnd();
  const out = `${head}${mk}${s.slice(tailIdx).trimStart()}`;
  const text =
    out.length <= max
      ? out
      : `${out.slice(0, Turn.safeSliceEnd(out, max - 1))}…`;
  return { text, truncated: true };
}

export function checkSubagentSchema(raw: string, schema: R) {
  try {
    const clean = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const val = JSON.parse(clean) as R;
    const spec = {
      name: DELEGATE_SUBAGENT_TOOL,
      description: "",
      parameters: Pi.Type.Unsafe(schema),
    };
    const call = {
      type: "toolCall" as const,
      id: "0",
      name: DELEGATE_SUBAGENT_TOOL,
      arguments: val,
    };
    Pi.validateToolArguments(spec, call);
    return null;
  } catch (e) {
    return [e instanceof Error ? e.message : "Invalid JSON"];
  }
}

export function safeSubagentTarget(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    return undefined;
  const r = args as R;
  for (const k of ["url", "query", "path", "file", "id", "target", "q"]) {
    const v = r[k];
    if (typeof v !== "string" || !v.trim()) continue;
    const red = v.replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@");
    const s = sanitizeRunError(red);
    return s.length > 96 ? `${s.slice(0, 95)}…` : s;
  }
  return undefined;
}

export function acquireSubagentSlot(
  pool: SubagentPool,
  maxC: number,
  sig?: AbortSignal,
): Promise<void> {
  if (sig?.aborted)
    return Promise.reject(new Error("Sub-agent cancelled before starting."));
  if (pool.active < maxC) {
    pool.active += 1;
    return Promise.resolve();
  }
  return new Promise<void>((res, rej) => {
    const wake = () => {
      sig?.removeEventListener("abort", ab);
      pool.active += 1;
      res();
    };
    const ab = () => {
      const i = pool.q.indexOf(wake);
      if (i !== -1) pool.q.splice(i, 1);
      rej(new Error("Sub-agent cancelled while waiting for a slot."));
    };
    pool.q.push(wake);
    sig?.addEventListener("abort", ab, { once: true });
  });
}

export const makeShortCacheStreamFn =
  (baseFn: PiCore.StreamFn, isStopped: () => boolean): PiCore.StreamFn =>
  (m, ctx, o) => {
    if (!isStopped() && !o?.signal?.aborted)
      return baseFn(m, ctx, { ...o, cacheRetention: "short" });
    const s = Pi.createAssistantMessageEventStream();
    const em = Adp.emptyAssistant(m, "aborted");
    queueMicrotask(() => {
      s.push({ type: "error", reason: "aborted", error: em });
      s.end(em);
    });
    return s;
  };

export const makeSubagentChokepoint = (
  st: SubagentRunState,
  allowed: ReadonlySet<string>,
  mode: SubagentMode,
  maxIt: number,
): Turn.ToolChokepoint => ({
  beforeToolCall: async ({ toolName }) => {
    if (st.stop) throw new DeniedError("Sub-agent stopped.");
    const n = toolName.toLowerCase();
    if (BLOCKED_SUBAGENT_TOOLS.has(n))
      throw new DeniedError(`Tool ${toolName} is forbidden in sub-agent.`);
    if (!allowed.has(n))
      throw new DeniedError(`Tool ${toolName} not permitted in ${mode}.`);
    if (st.calls >= maxIt) {
      st.hitMax = true;
      throw new DeniedError("Iteration budget reached.");
    }
  },
  afterToolCall: async ({ result, error }) =>
    error !== undefined
      ? { content: sanitizeRunError(Adp.errText(error)), isError: true }
      : {
          content: result?.content ?? "",
          details: result?.details,
          isError: false,
        },
});

export const mkSubagentFail = (
  subagentId: string,
  t0: number,
  role: string,
  mode: SubagentMode,
  status: DelegateSubagentResult["status"],
  exitReason: DelegateSubagentResult["exitReason"],
  error: string,
): DelegateSubagentResult => ({
  subagentId,
  role,
  mode,
  status,
  exitReason,
  truncated: false,
  untrusted: true,
  summary: "",
  error,
  durationMs: Date.now() - t0,
  apiCalls: 0,
  toolTrace: [],
});

export const buildSubagentDockItem = (
  m: SubagentMeta,
  status: Dock.SubagentStatus,
  ts: number,
  active: number,
  st: SubagentRunState,
  toolCount: number,
  summary?: string,
) => {
  const dur = Math.max(0, Math.round((ts - m.t0) / 100) / 10);
  return Dock.SubagentDockItemSchema.parse({
    id: m.id,
    toolCallId: m.toolCallId,
    role: m.role,
    mode: m.mode,
    goal: m.goal,
    status,
    startedAt: m.t0,
    updatedAt: ts,
    taskIndex: Math.max(0, m.callIdx - 1),
    taskCount: Math.max(m.callIdx, active),
    durationSeconds: dur,
    inputTokens: st.inTok,
    outputTokens: st.outTok,
    toolCount,
    ...(st.modelLabel ? { model: st.modelLabel } : {}),
    ...(st.curTool ? { currentTool: st.curTool } : {}),
    ...(summary ? { summary: redactSecrets(summary) } : {}),
  });
};

export function finalizeSubagentResult(input: {
  meta: SubagentMeta;
  st: SubagentRunState;
  cap: number;
  toolTrace: SubagentToolTraceEntry[];
  raw: string;
  fb?: string;
  outputSchema?: R;
  schemaErrs?: string[] | null;
}) {
  const { meta, st, cap, toolTrace, raw, fb, outputSchema, schemaErrs } = input;
  const ok = !st.stop && !fb;
  const isMax = st.stop === "max_iterations";
  const emptyMsg = isMax ? "Iteration limit reached." : ok ? "No output." : "";
  const { text, truncated } = truncateHeadTail(raw || emptyMsg, cap);
  const doneOk = ok || isMax;
  const status: DelegateSubagentResult["status"] = doneOk
    ? "completed"
    : st.stop === "inactivity_timeout"
      ? "timeout"
      : st.stop === "aborted"
        ? "interrupted"
        : "failed";
  const exitReason: DelegateSubagentResult["exitReason"] = doneOk
    ? isMax || st.hitMax
      ? "max_iterations"
      : "completed"
    : (st.stop ?? "error");
  const toks =
    st.inTok || st.outTok ? { input: st.inTok, output: st.outTok } : null;
  const out: DelegateSubagentResult = {
    subagentId: meta.id,
    role: meta.role,
    mode: meta.mode,
    status,
    exitReason,
    truncated,
    untrusted: true,
    summary: redactSecrets(text),
    durationMs: Date.now() - meta.t0,
    apiCalls: st.calls,
    ...(toks ? { tokens: toks } : {}),
    toolTrace,
  };
  let dockStatus: Dock.SubagentStatus;
  if (doneOk) {
    if (outputSchema) {
      const over = !schemaErrs && truncated;
      out.schemaValid = !schemaErrs && !over;
      if (over)
        out.schemaErrors = [
          `Validated JSON exceeded summary budget (${cap} chars).`,
        ];
      else if (schemaErrs) out.schemaErrors = schemaErrs;
    }
    dockStatus = exitReason === "max_iterations" ? "interrupted" : "completed";
  } else {
    out.error =
      st.stop === "inactivity_timeout"
        ? "Sub-agent timed out."
        : st.stop === "aborted"
          ? "Sub-agent aborted."
          : sanitizeRunError(fb ?? "Sub-agent failed.");
    dockStatus = st.stop === "aborted" ? "interrupted" : "failed";
  }
  return { out, dockStatus, textLen: text.length };
}

export function applySubagentEvent(
  e: PiCore.AgentEvent,
  c: {
    st: SubagentRunState;
    maxIt: number;
    pend: Map<string, string | undefined>;
    toolTrace: SubagentToolTraceEntry[];
    stop: (k: Exclude<SubagentStop, null>) => void;
    emitProgress: () => void;
    reset: () => void;
  },
): boolean {
  const { st, maxIt, pend, toolTrace } = c;
  c.reset();
  if (e.type === "turn_start") {
    st.calls += 1;
    st.streamText = "";
    if (st.calls > maxIt) {
      st.hitMax = true;
      c.stop("max_iterations");
      return true;
    }
    const thresh = Math.max(1, Math.floor(maxIt * 0.8));
    if (!st.wrap && maxIt > 1 && st.calls >= thresh) {
      st.wrap = true;
      st.pi?.steer({
        role: "user",
        content:
          "[Budget notice] You have used 80% of your iteration budget. Produce your final summary now.",
        timestamp: Date.now(),
      });
    }
  } else if (e.type === "message_update") {
    if (e.assistantMessageEvent.type === "text_delta")
      st.streamText += e.assistantMessageEvent.delta;
  } else if (e.type === "message_end" && e.message.role === "assistant") {
    const txt = Turn.extractAssistantText(e.message);
    if (txt.trim()) st.lastText = txt;
    st.inTok += e.message.usage?.input ?? 0;
    st.outTok += e.message.usage?.output ?? 0;
  } else if (e.type === "tool_execution_start") {
    st.inTool += 1;
    st.curTool = e.toolName;
    pend.set(e.toolCallId, safeSubagentTarget(e.args));
    c.emitProgress();
  } else if (e.type === "tool_execution_end") {
    st.inTool = Math.max(0, st.inTool - 1);
    const tg = pend.get(e.toolCallId);
    pend.delete(e.toolCallId);
    const txt = Adp.formatToolExecutionResult(e.result).trim();
    const isErr =
      e.isError || /^(?:Refused\.|Error:|Refused:|Denied:|Blocked:)/i.test(txt);
    toolTrace.push({
      tool: e.toolName,
      status: isErr ? "error" : "ok",
      ...(tg ? { target: tg } : {}),
    });
    if (st.inTool === 0) st.curTool = undefined;
    c.emitProgress();
  }
  return false;
}
