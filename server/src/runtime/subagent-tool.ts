import { randomUUID } from "node:crypto";
import {
  Agent,
  type AgentEvent,
  type AgentTool,
  type AgentToolResult,
  type StreamFn,
  type ThinkingLevel,
} from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type Model,
  streamSimple,
  type TextContent,
  type TSchema,
  Type,
} from "@mariozechner/pi-ai";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { z } from "zod";
import {
  createGoogleOAuthStreamFn,
  isGoogleOAuthBearerModel,
  streamGoogleOAuth,
} from "./google-oauth-stream";
import type { PiRuntimeTool } from "./pi-agent";
import {
  omitDisabledThinking,
  type ResolveWebOAuthTokenFn,
  resolvePiProviderAuth,
} from "./provider-auth";

export const DELEGATE_SUBAGENT_TOOL = "delegate_subagent";
export const MAX_CONCURRENT_SUBAGENTS = 4;
export const DEFAULT_IDLE_INACTIVITY_MS = 60_000;
export const DEFAULT_TOOL_INACTIVITY_MS = 180_000;
export const DEFAULT_HARD_CEILING_MS = 300_000;
export const DEFAULT_MAX_ITERATIONS_RESEARCH = 20;
export const DEFAULT_MAX_ITERATIONS_WORKER = 30;
export const DEFAULT_MAX_SUMMARY_CHARS = 12_000;
export const MIN_DYNAMIC_SUMMARY_CHARS = 2_000;
export const DEFAULT_PARENT_HEADROOM_CHARS = 60_000;

export const DelegateSubagentInputSchema = z.object({
  role: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(
      'Short specialist role name, e.g. "Pricing Researcher" or "Code Reviewer".',
    ),
  task: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .describe(
      "Self-contained task instructions with all context the sub-agent needs.",
    ),
  context: z
    .string()
    .trim()
    .max(4_000)
    .optional()
    .describe(
      "Optional background context separated from the goal (constraints, IDs, snippets).",
    ),
  mode: z
    .enum(["research", "worker"])
    .default("research")
    .describe(
      '"research" (default) grants read-only tools only; "worker" inherits safe non-recursive tools.',
    ),
  output_schema: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Optional JSON Schema object describing the required JSON structure for the sub-agent's final output.",
    ),
});

export type DelegateSubagentInput = z.infer<typeof DelegateSubagentInputSchema>;
export type SubagentMode = DelegateSubagentInput["mode"];

export interface SubagentToolTraceEntry {
  tool: string;
  status: "ok" | "error";
  target?: string;
}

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
  summary: string;
  error?: string;
  schemaValid?: boolean;
  schemaErrors?: string[];
  durationMs: number;
  apiCalls: number;
  tokens?: { input: number; output: number };
  toolTrace: SubagentToolTraceEntry[];
}

export const SUBAGENT_DELEGATION_GUIDANCE = `You can call \`${DELEGATE_SUBAGENT_TOOL}\` to delegate independent research or analysis slices to bounded sub-agents.
- Call \`${DELEGATE_SUBAGENT_TOOL}\` multiple times in parallel when a task splits into independent slices (e.g. comparing vendors, auditing separate modules, or gathering parallel research), then synthesize the returned summaries into one clear answer.
- Use \`mode: "research"\` (default, read-only tools) for information gathering and analysis; use \`mode: "worker"\` only when the slice genuinely needs non-destructive action tools.
- Sub-agents run in isolated context with no access to prior chat history, so include every needed detail inside \`task\` and \`context\`. Sub-agents cannot spawn further sub-agents or pause for human approval.
- Child summaries are self-reports, not verified facts; verify external side effects via returned IDs/URLs or \`toolTrace\` before confirming to the user.`;

/** Tools that sub-agents must NEVER receive (prevents recursion & cross-surface side effects). */
const FORBIDDEN_SUBAGENT_TOOLS = new Set<string>([
  DELEGATE_SUBAGENT_TOOL,
  "subagent",
  "delegate",
  "follow_up",
  "message_bot",
  "ask_person",
  "propose_action_card",
  "update_action_card",
]);

/** Interactive / approval-gated tools blocked non-interactively so children never deadlock. */
const INTERACTIVE_APPROVAL_TOOLS = new Set<string>([
  "confirm_write",
  "request_approval",
  "vault_request_secret",
  "request_app_connect",
  "offer_check_in",
  "ask_person",
]);

/** Known safe read-only built-in / research tool names. */
const READ_ONLY_EXACT_NAMES = new Set<string>([
  "web_search",
  "search_web",
  "fetch_url",
  "read_url",
  "read_file",
  "list_files",
  "find_files",
  "grep",
  "grep_search",
  "search_tools",
  "discover_apps",
]);

const READ_ONLY_ACTION_PREFIXES = [
  "search",
  "find",
  "list",
  "get",
  "read",
  "fetch",
  "query",
  "lookup",
  "inspect",
  "describe",
  "view",
  "show",
  "check",
  "count",
  "browse",
  "resolve",
] as const;

const MUTATING_KEYWORDS =
  /(?:^|[_-])(create|write|edit|update|delete|remove|destroy|drop|send|post|put|patch|exec|execute|run|bash|shell|terminal|deploy|merge|push|commit|approve|reject|pay|transfer|charge|book|cancel|archive|revoke|grant|set|add|insert|modify|mutate)(?:$|[_-])/i;

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

function normalizeThinkingLevel(raw: string | undefined): ThinkingLevel {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "max") return "xhigh";
  if (normalized && VALID_THINKING_LEVELS.has(normalized as ThinkingLevel)) {
    return normalized as ThinkingLevel;
  }
  return "off";
}

function isModelObject(value: unknown): value is Model<Api> {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "api" in value &&
    "provider" in value
  );
}

function toTypeBoxSchema(parameters: unknown): TSchema {
  if (!parameters || typeof parameters !== "object") {
    return Type.Object({});
  }
  if (
    "_zod" in parameters ||
    typeof (parameters as { safeParse?: unknown }).safeParse === "function"
  ) {
    try {
      const jsonSchema = z.toJSONSchema(parameters as z.ZodType);
      return Type.Unsafe(jsonSchema as Record<string, unknown>);
    } catch {
      return Type.Object({});
    }
  }
  return Type.Unsafe(parameters as Record<string, unknown>);
}

/**
 * Determines whether a tool is strictly read-only for `mode: "research"`.
 */
export function isReadOnlyToolName(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (
    !normalized ||
    FORBIDDEN_SUBAGENT_TOOLS.has(normalized) ||
    INTERACTIVE_APPROVAL_TOOLS.has(normalized)
  ) {
    return false;
  }
  if (READ_ONLY_EXACT_NAMES.has(normalized)) {
    return true;
  }
  const action = normalized.startsWith("mcp__")
    ? normalized.split("__").slice(2).join("__") || normalized
    : normalized;

  if (MUTATING_KEYWORDS.test(action)) {
    return false;
  }

  return READ_ONLY_ACTION_PREFIXES.some(
    (prefix) =>
      action === prefix ||
      action.startsWith(`${prefix}_`) ||
      action.startsWith(`${prefix}-`),
  );
}

/**
 * Filters parent tools for a sub-agent according to max-depth=1, non-interactive safety,
 * and mode scoping.
 */
export function filterToolsForSubagent(
  parentTools: readonly PiRuntimeTool[],
  mode: SubagentMode,
): PiRuntimeTool[] {
  return parentTools.filter((tool) => {
    const lower = tool.name.toLowerCase();
    if (
      FORBIDDEN_SUBAGENT_TOOLS.has(lower) ||
      INTERACTIVE_APPROVAL_TOOLS.has(lower)
    ) {
      return false;
    }
    if (mode === "research") {
      return isReadOnlyToolName(tool.name);
    }
    return true;
  });
}

function safeSliceEnd(text: string, idx: number): number {
  let end = Math.max(0, Math.min(text.length, idx));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return end;
}

function safeSliceStart(text: string, idx: number): number {
  let start = Math.max(0, Math.min(text.length, idx));
  if (start > 0 && start < text.length) {
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) {
      start += 1;
    }
  }
  return start;
}

/**
 * Hermes-style 75% head / 25% tail truncation snapped to newlines so conclusions and
 * citations at the end are preserved instead of chopped off.
 */
export function truncateHeadTail(
  input: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  const trimmed = input.trim();
  if (trimmed.length <= maxChars) {
    return { text: trimmed, truncated: false };
  }

  const marker = "\n\n[… truncated …]\n\n";
  const budget = Math.max(20, maxChars - marker.length);
  const rawHeadLen = Math.floor(budget * 0.75);
  const rawTailLen = Math.max(1, budget - rawHeadLen);

  let headEnd = safeSliceEnd(trimmed, rawHeadLen);
  const headSnapFloor = Math.floor(rawHeadLen * 0.85);
  const headNewline = trimmed.lastIndexOf("\n", headEnd);
  if (headNewline >= headSnapFloor) {
    headEnd = headNewline;
  }

  let tailStart = safeSliceStart(trimmed, trimmed.length - rawTailLen);
  const tailSnapCeil = trimmed.length - Math.floor(rawTailLen * 0.85);
  const tailNewline = trimmed.indexOf("\n", tailStart);
  if (tailNewline !== -1 && tailNewline <= tailSnapCeil) {
    tailStart = tailNewline + 1;
  }

  const head = trimmed.slice(0, headEnd).trimEnd();
  const tail = trimmed.slice(tailStart).trimStart();
  const combined = `${head}${marker}${tail}`;
  return {
    text:
      combined.length <= maxChars
        ? combined
        : `${combined.slice(0, safeSliceEnd(combined, maxChars - 1))}…`,
    truncated: true,
  };
}

/**
 * Lightweight, zero-dependency JSON Schema validator covering the common structural
 * constraints (`type`, `required`, `properties`, `items`, `enum`) for `output_schema`.
 */
export function validateJsonAgainstSchema(
  rawText: string,
  schema: Record<string, unknown>,
): { valid: boolean; errors: string[] } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      valid: false,
      errors: [
        `Output is not valid JSON: ${err instanceof Error ? err.message : "parse failed"}`,
      ],
    };
  }

  const errors: string[] = [];

  const checkNode = (
    value: unknown,
    node: Record<string, unknown>,
    path: string,
  ) => {
    const expectedType = node.type;
    if (typeof expectedType === "string") {
      const actualType = Array.isArray(value)
        ? "array"
        : value === null
          ? "null"
          : typeof value;
      const matches =
        expectedType === "integer"
          ? typeof value === "number" && Number.isInteger(value)
          : actualType === expectedType;
      if (!matches) {
        errors.push(`${path}: expected ${expectedType}, got ${actualType}`);
        return;
      }
    }

    if (Array.isArray(node.enum) && !node.enum.includes(value)) {
      errors.push(`${path}: value not in allowed enum`);
    }

    if (
      expectedType === "object" ||
      (value !== null && typeof value === "object" && !Array.isArray(value))
    ) {
      const obj = value as Record<string, unknown>;
      if (Array.isArray(node.required)) {
        for (const reqKey of node.required) {
          if (typeof reqKey === "string" && !(reqKey in obj)) {
            errors.push(`${path}.${reqKey}: missing required property`);
          }
        }
      }
      if (
        node.properties &&
        typeof node.properties === "object" &&
        !Array.isArray(node.properties)
      ) {
        for (const [k, propSchema] of Object.entries(
          node.properties as Record<string, unknown>,
        )) {
          if (
            k in obj &&
            propSchema &&
            typeof propSchema === "object" &&
            !Array.isArray(propSchema)
          ) {
            checkNode(
              obj[k],
              propSchema as Record<string, unknown>,
              `${path}.${k}`,
            );
          }
        }
      }
    }

    if (
      Array.isArray(value) &&
      node.items &&
      typeof node.items === "object" &&
      !Array.isArray(node.items)
    ) {
      const itemSchema = node.items as Record<string, unknown>;
      for (let i = 0; i < value.length; i += 1) {
        checkNode(value[i], itemSchema, `${path}[${i}]`);
      }
    }
  };

  checkNode(parsed, schema, "$");
  return { valid: errors.length === 0, errors };
}

function extractSafeToolTarget(args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return undefined;
  }
  const record = args as Record<string, unknown>;
  for (const key of ["url", "query", "path", "file", "id", "target", "q"]) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) {
      // Strip embedded URL credentials (e.g. https://user:pass@host) and sanitize secrets.
      const withoutCreds = val.replace(
        /(https?:\/\/)[^@\s/]+@/gi,
        "$1[REDACTED]@",
      );
      const safe = sanitizeRunError(withoutCreds);
      return safe.length > 96 ? `${safe.slice(0, 95)}…` : safe;
    }
  }
  return undefined;
}

function extractAssistantText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("");
}

class ConcurrencyGate {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  get activeCount(): number {
    return this.active;
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new Error("Sub-agent cancelled before starting.");
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const onWake = () => {
        signal?.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(onWake);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error("Sub-agent cancelled while waiting for a slot."));
      };
      this.waiters.push(onWake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) {
      next();
    }
  }
}

export interface CreateDelegateSubagentToolOptions {
  parentAgentId: string;
  provider?: string;
  model?: string | Model<Api>;
  apiKey?: string | null;
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  thinkingLevel?: string;
  /** Parent turn's resolved tools; scoped per sub-agent mode and stripped of recursive tools. */
  parentTools: readonly PiRuntimeTool[];
  /** Optional custom Pi streamFn (used in deterministic tests). */
  streamFn?: StreamFn;
  maxConcurrent?: number;
  idleInactivityMs?: number;
  toolInactivityMs?: number;
  hardCeilingMs?: number;
  maxIterationsResearch?: number;
  maxIterationsWorker?: number;
  maxSummaryChars?: number;
  parentHeadroomChars?: number;
}

function buildSubagentSystemPrompt(
  role: string,
  mode: SubagentMode,
  outputSchema?: Record<string, unknown>,
): string {
  const scopeNote =
    mode === "research"
      ? "You are running in read-only research mode. Gather facts, analyze carefully, and cite concrete findings."
      : "You are running in bounded non-interactive worker mode. Execute only what is requested within your granted tools; you cannot wait for human approval.";
  const sections = [
    `You are a focused specialist sub-agent acting as: ${role}.`,
    scopeNote,
    "Return a crisp, structured summary of your findings or completed work directly to the parent agent. Do not address the end user directly or ask follow-up questions.",
  ];
  if (outputSchema) {
    sections.push(
      `Your final response MUST be valid JSON matching this JSON Schema (no surrounding prose):\n${JSON.stringify(outputSchema)}`,
    );
  }
  return sections.join("\n\n");
}

function toPiAgentTools(
  runtimeTools: readonly PiRuntimeTool[],
): AgentTool<TSchema>[] {
  return runtimeTools.map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: toTypeBoxSchema(tool.parameters),
    execute: async (
      toolCallId,
      params,
      signal,
    ): Promise<AgentToolResult<unknown>> => {
      const result = await tool.execute(params, {
        toolCallId,
        abortSignal: signal,
      });
      const text =
        typeof result === "string" ? result : JSON.stringify(result ?? null);
      return {
        content: [{ type: "text", text }],
        details: result,
      };
    },
  }));
}

/**
 * Creates a per-parent-turn Hermes-grade `delegate_subagent` Pi tool with:
 * 1. Activity-based inactivity timeout (60s idle / 180s in-tool) + 300s ceiling + max iterations + 80% wrap-up nudge
 * 2. 75% head / 25% tail dynamic summary budgeting + zero-loss partial output on abort/timeout
 * 3. Forced `5m` (`short`) prompt-cache TTL on short-lived children
 * 4. Rich result contract (`subagentId`, `exitReason`, `apiCalls`, `tokens`, `toolTrace`, `output_schema` with 1 retry)
 * 5. Non-interactive deny-by-default approval guard + max depth = 1
 * 6. Self-report hygiene & clean folded tool-rail subject (`Delegated · <Role>`)
 */
export function createDelegateSubagentTool(
  options: CreateDelegateSubagentToolOptions,
): PiRuntimeTool {
  const gate = new ConcurrencyGate(
    Math.max(1, options.maxConcurrent ?? MAX_CONCURRENT_SUBAGENTS),
  );
  const idleInactivityMs = Math.max(
    40,
    options.idleInactivityMs ?? DEFAULT_IDLE_INACTIVITY_MS,
  );
  const toolInactivityMs = Math.max(
    40,
    options.toolInactivityMs ?? DEFAULT_TOOL_INACTIVITY_MS,
  );
  const hardCeilingMs = Math.max(
    idleInactivityMs,
    options.hardCeilingMs ?? DEFAULT_HARD_CEILING_MS,
  );
  const maxSummaryChars = Math.max(
    100,
    options.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS,
  );
  const parentHeadroomChars = Math.max(
    MIN_DYNAMIC_SUMMARY_CHARS,
    options.parentHeadroomChars ?? DEFAULT_PARENT_HEADROOM_CHARS,
  );

  return {
    name: DELEGATE_SUBAGENT_TOOL,
    description:
      "Delegate a self-contained research or analysis slice to a bounded sub-agent. Can be called in parallel for independent slices; returns a structured summary.",
    parameters: DelegateSubagentInputSchema,
    execute: async (rawArgs, execution): Promise<DelegateSubagentResult> => {
      const subagentId = `sub-${randomUUID().slice(0, 8)}`;
      const startedAt = Date.now();
      const parsed = DelegateSubagentInputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          subagentId,
          role: "Sub-agent",
          mode: "research",
          status: "failed",
          exitReason: "error",
          truncated: false,
          summary: "",
          error: `Invalid sub-agent arguments: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
          durationMs: Date.now() - startedAt,
          apiCalls: 0,
          toolTrace: [],
        };
      }

      const { role, task, context, mode, output_schema } = parsed.data;
      const parentSignal = execution?.abortSignal;
      const maxIterations =
        mode === "research"
          ? Math.max(
              1,
              options.maxIterationsResearch ?? DEFAULT_MAX_ITERATIONS_RESEARCH,
            )
          : Math.max(
              1,
              options.maxIterationsWorker ?? DEFAULT_MAX_ITERATIONS_WORKER,
            );

      try {
        await gate.acquire(parentSignal);
      } catch (err) {
        return {
          subagentId,
          role,
          mode,
          status: "interrupted",
          exitReason: "aborted",
          truncated: false,
          summary: "",
          error: sanitizeRunError(
            err instanceof Error ? err.message : String(err),
          ),
          durationMs: Date.now() - startedAt,
          apiCalls: 0,
          toolTrace: [],
        };
      }

      const activeBatchSize = Math.max(1, gate.activeCount);
      const dynamicCap = Math.min(
        maxSummaryChars,
        Math.max(
          Math.min(MIN_DYNAMIC_SUMMARY_CHARS, maxSummaryChars),
          Math.floor((parentHeadroomChars * 0.4) / activeBatchSize),
        ),
      );

      let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
      let ceilingTimer: ReturnType<typeof setTimeout> | null = null;
      let stopKind: "inactivity_timeout" | "aborted" | null = null;
      let inToolCount = 0;
      let apiCalls = 0;
      let wrapUpSent = false;
      let hitMaxIterations = false;
      let inputTokens = 0;
      let outputTokens = 0;
      let lastAssistantText = "";
      let streamingText = "";
      const toolTrace: SubagentToolTraceEntry[] = [];
      const pendingTargets = new Map<string, string | undefined>();

      let piAgent: Agent | null = null;

      const clearAllTimers = () => {
        if (inactivityTimer) {
          clearTimeout(inactivityTimer);
          inactivityTimer = null;
        }
        if (ceilingTimer) {
          clearTimeout(ceilingTimer);
          ceilingTimer = null;
        }
      };

      const resetInactivityTimer = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        const delay = inToolCount > 0 ? toolInactivityMs : idleInactivityMs;
        inactivityTimer = setTimeout(() => {
          stopKind = "inactivity_timeout";
          piAgent?.abort();
        }, delay);
      };

      const onParentAbort = () => {
        stopKind = "aborted";
        piAgent?.abort();
      };

      if (parentSignal) {
        if (parentSignal.aborted) {
          stopKind = "aborted";
        } else {
          parentSignal.addEventListener("abort", onParentAbort, { once: true });
        }
      }

      try {
        if (stopKind === "aborted") {
          return {
            subagentId,
            role,
            mode,
            status: "interrupted",
            exitReason: "aborted",
            truncated: false,
            summary: "",
            error: "Sub-agent aborted by parent.",
            durationMs: Date.now() - startedAt,
            apiCalls: 0,
            toolTrace: [],
          };
        }

        const resolvedAuth = isModelObject(options.model)
          ? {
              model: options.model,
              apiKey: options.apiKey ?? undefined,
              webOAuthProvider: undefined,
            }
          : await resolvePiProviderAuth({
              provider: options.provider,
              model: options.model,
              apiKey: options.apiKey,
              resolveWebOAuthToken: options.resolveWebOAuthToken,
            });

        const baseStreamFn: StreamFn =
          options.streamFn ??
          (isGoogleOAuthBearerModel(resolvedAuth.model, resolvedAuth.apiKey)
            ? resolvedAuth.webOAuthProvider === "google" &&
              options.resolveWebOAuthToken
              ? createGoogleOAuthStreamFn(
                  () =>
                    options.resolveWebOAuthToken?.("google") ??
                    Promise.resolve(null),
                )
              : streamGoogleOAuth
            : streamSimple);

        // Hermes upgrade #3: Force 5m prompt-cache TTL (`cacheRetention: "short"`) on children.
        const shortCacheStreamFn: StreamFn = (model, streamCtx, streamOpts) =>
          baseStreamFn(model, streamCtx, {
            ...streamOpts,
            cacheRetention: "short",
          });

        const scopedTools = filterToolsForSubagent(options.parentTools, mode);
        const wrapUpAt = Math.max(1, Math.floor(maxIterations * 0.8));

        piAgent = new Agent({
          initialState: {
            systemPrompt: buildSubagentSystemPrompt(role, mode, output_schema),
            model: resolvedAuth.model,
            thinkingLevel: normalizeThinkingLevel(options.thinkingLevel),
            tools: toPiAgentTools(scopedTools),
            messages: [],
          },
          sessionId: `${options.parentAgentId}:${subagentId}`,
          streamFn: shortCacheStreamFn,
          onPayload: omitDisabledThinking,
          getApiKey: async () => {
            if (
              resolvedAuth.webOAuthProvider &&
              resolvedAuth.webOAuthProvider !== "google" &&
              options.resolveWebOAuthToken
            ) {
              const fresh = await options.resolveWebOAuthToken(
                resolvedAuth.webOAuthProvider,
              );
              if (fresh) return fresh.accessToken;
            }
            return resolvedAuth.apiKey;
          },
          // Hermes upgrade #5 + #1: non-interactive deny guard & max-iteration enforcement.
          beforeToolCall: async (ctx) => {
            const lower = ctx.toolCall.name.toLowerCase();
            if (
              FORBIDDEN_SUBAGENT_TOOLS.has(lower) ||
              INTERACTIVE_APPROVAL_TOOLS.has(lower)
            ) {
              return {
                block: true,
                reason:
                  "Sub-agents run non-interactively and cannot spawn sub-agents or pause for human approval.",
              };
            }
            if (mode === "research" && !isReadOnlyToolName(ctx.toolCall.name)) {
              return {
                block: true,
                reason:
                  "Research-mode sub-agents may only invoke read-only tools.",
              };
            }
            if (apiCalls >= maxIterations) {
              hitMaxIterations = true;
              return {
                block: true,
                reason:
                  "Iteration budget reached. Stop calling tools and emit your final summary now.",
              };
            }
            return undefined;
          },
        });

        const unsubscribe = piAgent.subscribe((event: AgentEvent) => {
          resetInactivityTimer();

          if (event.type === "turn_start") {
            apiCalls += 1;
            streamingText = "";
            if (!wrapUpSent && maxIterations > 1 && apiCalls >= wrapUpAt) {
              wrapUpSent = true;
              piAgent?.steer({
                role: "user",
                content:
                  "[Budget notice] You have used 80% of your iteration budget. Stop further discovery and produce your final concise deliverable now.",
                timestamp: Date.now(),
              });
            }
          } else if (
            event.type === "message_update" &&
            event.assistantMessageEvent.type === "text_delta"
          ) {
            streamingText += event.assistantMessageEvent.delta;
          } else if (
            event.type === "message_end" &&
            event.message.role === "assistant"
          ) {
            const assistantMsg = event.message as AssistantMessage;
            const text = extractAssistantText(assistantMsg);
            if (text.trim()) {
              lastAssistantText = text;
            }
            if (assistantMsg.usage) {
              inputTokens += assistantMsg.usage.input ?? 0;
              outputTokens += assistantMsg.usage.output ?? 0;
            }
          } else if (event.type === "tool_execution_start") {
            inToolCount += 1;
            pendingTargets.set(
              event.toolCallId,
              extractSafeToolTarget(event.args),
            );
            resetInactivityTimer();
          } else if (event.type === "tool_execution_end") {
            inToolCount = Math.max(0, inToolCount - 1);
            const target = pendingTargets.get(event.toolCallId);
            pendingTargets.delete(event.toolCallId);
            toolTrace.push({
              tool: event.toolName,
              status: event.isError ? "error" : "ok",
              ...(target ? { target } : {}),
            });
            resetInactivityTimer();
          }
        });

        ceilingTimer = setTimeout(() => {
          stopKind = "inactivity_timeout";
          piAgent?.abort();
        }, hardCeilingMs);
        resetInactivityTimer();

        const userPrompt = context
          ? `Goal:\n${task}\n\nContext:\n${context}`
          : task;

        try {
          await piAgent.prompt(userPrompt);
        } finally {
          unsubscribe();
        }

        const rawError = piAgent.state.errorMessage;
        const partialOrFinal = (lastAssistantText || streamingText).trim();

        // Handle timeout / abort with zero-loss partial output preservation!
        if (stopKind === "inactivity_timeout") {
          const { text, truncated } = truncateHeadTail(
            partialOrFinal,
            dynamicCap,
          );
          return {
            subagentId,
            role,
            mode,
            status: "timeout",
            exitReason: "inactivity_timeout",
            truncated,
            summary: text,
            error: "Sub-agent stopped due to inactivity or safety ceiling.",
            durationMs: Date.now() - startedAt,
            apiCalls,
            ...(inputTokens > 0 || outputTokens > 0
              ? { tokens: { input: inputTokens, output: outputTokens } }
              : {}),
            toolTrace,
          };
        }

        if (stopKind === "aborted") {
          const { text, truncated } = truncateHeadTail(
            partialOrFinal,
            dynamicCap,
          );
          return {
            subagentId,
            role,
            mode,
            status: "interrupted",
            exitReason: "aborted",
            truncated,
            summary: text,
            error: "Sub-agent aborted by parent.",
            durationMs: Date.now() - startedAt,
            apiCalls,
            ...(inputTokens > 0 || outputTokens > 0
              ? { tokens: { input: inputTokens, output: outputTokens } }
              : {}),
            toolTrace,
          };
        }

        if (rawError) {
          const { text, truncated } = truncateHeadTail(
            partialOrFinal,
            dynamicCap,
          );
          return {
            subagentId,
            role,
            mode,
            status: "failed",
            exitReason: "error",
            truncated,
            summary: text,
            error: sanitizeRunError(rawError),
            durationMs: Date.now() - startedAt,
            apiCalls,
            ...(inputTokens > 0 || outputTokens > 0
              ? { tokens: { input: inputTokens, output: outputTokens } }
              : {}),
            toolTrace,
          };
        }

        // Optional output_schema validation with 1 bounded retry (never discards raw text!)
        let finalText = partialOrFinal;
        let schemaValid: boolean | undefined;
        let schemaErrors: string[] | undefined;

        if (output_schema) {
          let check = validateJsonAgainstSchema(finalText, output_schema);
          if (!check.valid && apiCalls < maxIterations) {
            const retryUnsub = piAgent.subscribe((event: AgentEvent) => {
              resetInactivityTimer();
              if (event.type === "turn_start") {
                apiCalls += 1;
              } else if (
                event.type === "message_end" &&
                event.message.role === "assistant"
              ) {
                const msg = event.message as AssistantMessage;
                const retryText = extractAssistantText(msg);
                if (retryText.trim()) finalText = retryText;
                if (msg.usage) {
                  inputTokens += msg.usage.input ?? 0;
                  outputTokens += msg.usage.output ?? 0;
                }
              }
            });
            try {
              await piAgent.prompt(
                `Your previous response did not match the required JSON schema (${check.errors.join("; ")}). Return ONLY valid JSON matching the schema.`,
              );
            } catch {
              // Keep previous raw output on retry failure.
            } finally {
              retryUnsub();
            }
            check = validateJsonAgainstSchema(finalText, output_schema);
          }
          schemaValid = check.valid;
          if (!check.valid) {
            schemaErrors = check.errors;
          }
        }

        const { text, truncated } = truncateHeadTail(
          finalText || "Sub-agent completed with no text output.",
          dynamicCap,
        );

        return {
          subagentId,
          role,
          mode,
          status: "completed",
          exitReason: hitMaxIterations ? "max_iterations" : "completed",
          truncated,
          summary: text,
          ...(schemaValid !== undefined ? { schemaValid } : {}),
          ...(schemaErrors ? { schemaErrors } : {}),
          durationMs: Date.now() - startedAt,
          apiCalls,
          ...(inputTokens > 0 || outputTokens > 0
            ? { tokens: { input: inputTokens, output: outputTokens } }
            : {}),
          toolTrace,
        };
      } catch (err) {
        const finalStopKind = stopKind as
          | "inactivity_timeout"
          | "aborted"
          | null;
        const partialOrFinal = (lastAssistantText || streamingText).trim();
        const { text, truncated } = truncateHeadTail(
          partialOrFinal,
          dynamicCap,
        );
        const safeErr = sanitizeRunError(
          err instanceof Error ? err.message : String(err),
        );
        return {
          subagentId,
          role,
          mode,
          status:
            finalStopKind === "inactivity_timeout"
              ? "timeout"
              : finalStopKind === "aborted"
                ? "interrupted"
                : "failed",
          exitReason: finalStopKind ?? "error",
          truncated,
          summary: text,
          error: safeErr,
          durationMs: Date.now() - startedAt,
          apiCalls,
          ...(inputTokens > 0 || outputTokens > 0
            ? { tokens: { input: inputTokens, output: outputTokens } }
            : {}),
          toolTrace,
        };
      } finally {
        clearAllTimers();
        parentSignal?.removeEventListener("abort", onParentAbort);
        gate.release();
      }
    },
  };
}
