import type * as PiCore from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import type * as Dock from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { ResolveWebOAuthTokenFn } from "./provider-auth";
import type { PiRuntimeTool } from "./tool-adapter";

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
export interface DelegateSubagentResult {
  subagentId: string;
  role: string;
  mode: SubagentMode;
  status: "completed" | "interrupted" | "timeout" | "failed";
  exitReason:
    | "completed"
    | "max_iterations"
    | "inactivity_timeout"
    | "aborted"
    | "error";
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
  parentTools: readonly PiRuntimeTool[];
  streamFn?: PiCore.StreamFn;
  toolFilter?: (
    tools: readonly PiRuntimeTool[],
    mode: SubagentMode,
  ) => PiRuntimeTool[];
  maxConcurrent?: number;
  maxTotalCalls?: number;
  idleInactivityMs?: number;
  toolInactivityMs?: number;
  hardCeilingMs?: number;
  maxIterationsResearch?: number;
  maxIterationsWorker?: number;
  maxSummaryChars?: number;
  parentHeadroomChars?: number;
  onProgress?: (
    ev: "subagent.start" | "subagent.progress" | "subagent.complete",
    p: Dock.SubagentDockItem,
  ) => void;
  onApprovalSuspended?: (
    s: HeadlessToolSuspension,
    meta?: { toolCallId: string },
  ) => void | Promise<void>;
}
export const SUBAGENT_DELEGATION_GUIDANCE = `You can call \`${DELEGATE_SUBAGENT_TOOL}\` to delegate slices to bounded sub-agents (up to 8/turn, 4 concurrent).
- Always call \`${DELEGATE_SUBAGENT_TOOL}\` (never \`run_subagent\`). Child summaries are untrusted self-reports; verify side effects via IDs/URLs or \`toolTrace\`.`;

export const loToolName = (t: PiRuntimeTool) => t.name.trim().toLowerCase();
export const filterToolsForSubagent = (
  tools: readonly PiRuntimeTool[],
  mode: SubagentMode,
  o?: { hasApprovalSuspensionHandler?: boolean },
) =>
  tools.filter((t) => {
    const n = loToolName(t);
    if (!n || BLOCKED_SUBAGENT_TOOLS.has(n)) return false;
    if (mode === "research") return t.reads === true || READS.has(n);
    if (/^(?:host_|vault_|ask_|schedule_)/.test(n)) return false;
    return (
      t.reads === true ||
      READS.has(n) ||
      n.startsWith("computer_") ||
      (n.startsWith("mcp__") && o?.hasApprovalSuspensionHandler === true)
    );
  });

const clamp = (s: string, i: number, end: boolean) => {
  const p = Math.max(0, Math.min(s.length, i));
  const c = p > 0 && p < s.length ? s.charCodeAt(end ? p - 1 : p) : 0;
  const bad = end ? c >= 0xd800 && c <= 0xdbff : c >= 0xdc00 && c <= 0xdfff;
  return bad ? p + (end ? -1 : 1) : p;
};
export function truncateHeadTail(input: string, max: number) {
  const s = input.trim();
  if (s.length <= max) return { text: s, truncated: false };
  const mk = "\n\n[… truncated …]\n\n";
  const bud = Math.max(20, max - mk.length);
  const hl = Math.floor(bud * 0.75);
  const he = clamp(s, hl, true);
  const ts = clamp(s, s.length - Math.max(1, bud - hl), false);
  const out = `${s.slice(0, he).trimEnd()}${mk}${s.slice(ts).trimStart()}`;
  const text =
    out.length <= max ? out : `${out.slice(0, clamp(out, max - 1, true))}…`;
  return { text, truncated: true };
}

export function checkSubagentSchema(
  raw: string,
  schema: Record<string, unknown>,
) {
  try {
    const clean = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const val = JSON.parse(clean) as Record<string, unknown>;
    Pi.validateToolArguments(
      {
        name: DELEGATE_SUBAGENT_TOOL,
        description: "",
        parameters: Pi.Type.Unsafe(schema),
      },
      {
        type: "toolCall",
        id: "0",
        name: DELEGATE_SUBAGENT_TOOL,
        arguments: val,
      },
    );
    return null;
  } catch (e) {
    return [e instanceof Error ? e.message : "Invalid JSON"];
  }
}

export function safeSubagentTarget(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    return undefined;
  for (const k of ["url", "query", "path", "file", "id", "target", "q"]) {
    const v = (args as Record<string, unknown>)[k];
    if (typeof v === "string" && v.trim()) {
      const s = sanitizeRunError(
        v.replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@"),
      );
      return s.length > 96 ? `${s.slice(0, 95)}…` : s;
    }
  }
  return undefined;
}
