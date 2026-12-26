import { isCorrectedError, isRefusalError } from "./refusal";
import {
  brandOrgScope,
  type CompiledToolSpec,
  type SafeFetchFn,
  type ToolAccessPreset,
  type ToolAnnotations,
  type ToolContext,
  type ToolDataTrust,
  type ToolExecutionMode,
  type ToolResult,
  type VerifiedOrgScope,
  type z,
} from "./tool";

export interface FauxToolCall {
  readonly id?: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface FauxTurnScript {
  readonly text?: string;
  readonly toolCalls?: readonly FauxToolCall[];
  readonly error?: Error;
  readonly stopReason?: "stop" | "toolUse" | "error";
}

export interface FauxProviderHandle extends Disposable {
  readonly remaining: () => number;
  readonly dispose: () => void;
}

interface FauxRegistration {
  readonly id: number;
  readonly turns: FauxTurnScript[];
}

let nextRegistrationId = 1;
const fauxStack: FauxRegistration[] = [];

export function registerFauxProvider(
  script: readonly FauxTurnScript[],
): FauxProviderHandle {
  const entry: FauxRegistration = {
    id: nextRegistrationId++,
    turns: [...script],
  };
  fauxStack.push(entry);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const idx = fauxStack.findIndex((item) => item.id === entry.id);
    if (idx >= 0) fauxStack.splice(idx, 1);
  };

  return {
    remaining: () => entry.turns.length,
    dispose,
    [Symbol.dispose]: dispose,
  };
}

export interface ExecutableTool<TDeps = Record<string, never>> {
  readonly name: string;
  readonly label: string;
  readonly toolset: string;
  readonly access: ToolAccessPreset;
  readonly deferred: boolean;
  readonly annotations: Readonly<ToolAnnotations>;
  readonly executionMode: ToolExecutionMode;
  readonly dataTrust: ToolDataTrust;
  readonly input: z.ZodObject<z.ZodRawShape>;
  execute(
    args: Readonly<Record<string, unknown>>,
    ctx: ToolContext<TDeps>,
  ): Promise<ToolResult>;
}

export interface ToolCallRecord {
  readonly callId: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly result?: ToolResult;
  readonly error?: unknown;
  readonly untrusted: boolean;
  readonly steeringText?: string;
}

export interface TestAgentOptions<TDeps = Record<string, never>> {
  readonly tools?: readonly ExecutableTool<TDeps>[];
  readonly scope?: VerifiedOrgScope;
  readonly deps?: TDeps;
  readonly safeFetch?: SafeFetchFn;
  readonly script?: readonly FauxTurnScript[];
  readonly maxTurns?: number;
  readonly beforeToolCall?: (call: {
    readonly tool: ExecutableTool<TDeps>;
    readonly args: Readonly<Record<string, unknown>>;
    readonly scope: VerifiedOrgScope;
  }) => Promise<void> | void;
  readonly afterToolCall?: (event: {
    readonly tool: ExecutableTool<TDeps>;
    readonly result?: ToolResult;
    readonly error?: unknown;
    readonly untrusted: boolean;
  }) => Promise<void> | void;
}

export interface TestAgentPromptResult {
  readonly text: string;
  readonly turns: number;
  readonly toolCalls: readonly ToolCallRecord[];
  readonly events: readonly {
    readonly name: string;
    readonly value: unknown;
  }[];
  readonly steeringNotes: readonly string[];
}

export interface TestAgentHandle {
  prompt(
    userMessage: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<TestAgentPromptResult>;
}

/** Mint a branded `VerifiedOrgScope` strictly for offline Tier-1 unit tests. */
export function createTestOrgScope(
  overrides: Partial<{
    readonly orgId: string;
    readonly actorId: string;
    readonly role: "admin" | "user";
  }> = {},
): VerifiedOrgScope {
  return brandOrgScope({
    orgId: overrides.orgId ?? "org-test",
    actorId: overrides.actorId ?? "user-test",
    role: overrides.role ?? "user",
  });
}

/** Offline `safeFetch` stub that fails closed on any unmocked network request. */
export function createOfflineSafeFetch(
  routes: Readonly<
    Record<string, Response | (() => Response | Promise<Response>)>
  > = {},
): SafeFetchFn {
  return async (url) => {
    const key = typeof url === "string" ? url : url.toString();
    const handler = routes[key];
    if (!handler) {
      throw new Error(
        `Offline test blocked unmocked network fetch to "${key}". Register a route in createOfflineSafeFetch().`,
      );
    }
    return typeof handler === "function" ? handler() : handler.clone();
  };
}

/** Adapt a strongly typed `CompiledToolSpec` into an `ExecutableTool` without unsafe casts. */
export function asExecutableTool<
  TInput extends z.ZodObject<z.ZodRawShape>,
  TDeps,
  TDetails,
>(
  tool: Readonly<CompiledToolSpec<TInput, TDeps, TDetails>>,
): ExecutableTool<TDeps> {
  return {
    name: tool.name,
    label: tool.label,
    toolset: tool.toolset,
    access: tool.access,
    deferred: tool.deferred,
    annotations: tool.annotations,
    executionMode: tool.executionMode,
    dataTrust: tool.dataTrust,
    input: tool.input,
    execute(rawArgs, ctx) {
      const parsed = tool.input.parse(rawArgs);
      return tool.execute(parsed, ctx);
    },
  };
}

const EMPTY_DEPS: Record<string, never> = Object.freeze({});

export function createTestAgent<TDeps = Record<string, never>>(
  opts: TestAgentOptions<TDeps> = {},
): TestAgentHandle {
  const toolMap = new Map<string, ExecutableTool<TDeps>>();
  for (const tool of opts.tools ?? []) {
    if (toolMap.has(tool.name)) {
      throw new Error(`Duplicate test tool "${tool.name}".`);
    }
    toolMap.set(tool.name, tool);
  }
  const scope = opts.scope ?? createTestOrgScope();
  const safeFetch = opts.safeFetch ?? createOfflineSafeFetch();
  const maxTurns = opts.maxTurns ?? 10;
  const localQueue = opts.script ? [...opts.script] : null;
  const resolvedDeps = opts.deps ?? (EMPTY_DEPS as TDeps);

  const nextTurn = (): FauxTurnScript | undefined => {
    if (localQueue) return localQueue.shift();
    const active = fauxStack[fauxStack.length - 1];
    return active?.turns.shift();
  };

  return {
    async prompt(_userMessage, options) {
      const signal = options?.signal ?? new AbortController().signal;
      const toolCalls: ToolCallRecord[] = [];
      const events: { readonly name: string; readonly value: unknown }[] = [];
      const steeringNotes: string[] = [];
      const textParts: string[] = [];
      let turns = 0;

      while (turns < maxTurns) {
        if (signal.aborted) throw new Error("Test agent prompt aborted.");
        const turn = nextTurn();
        if (!turn) break;
        turns += 1;
        if (turn.error) throw turn.error;
        if (turn.text) textParts.push(turn.text);
        if (!turn.toolCalls || turn.toolCalls.length === 0) break;

        for (let i = 0; i < turn.toolCalls.length; i++) {
          const call = turn.toolCalls[i];
          if (!call) continue;
          const callId = call.id ?? `call_${turns}_${i + 1}`;
          const tool = toolMap.get(call.name);
          if (!tool) {
            throw new Error(`Test agent called unknown tool "${call.name}".`);
          }
          const parsed = tool.input.safeParse(call.args);
          if (!parsed.success) {
            throw new Error(
              `Invalid arguments for tool "${call.name}": ${parsed.error.message}`,
            );
          }
          const untrusted = tool.dataTrust === "external-untrusted";
          const ctx: ToolContext<TDeps> = {
            scope,
            signal,
            deps: resolvedDeps,
            safeFetch,
            emitCustomEvent: (name, value) => {
              events.push({ name, value });
            },
          };

          try {
            await opts.beforeToolCall?.({ tool, args: parsed.data, scope });
            const result = await tool.execute(parsed.data, ctx);
            await opts.afterToolCall?.({ tool, result, untrusted });
            toolCalls.push({
              callId,
              name: tool.name,
              args: parsed.data,
              result,
              untrusted,
            });
          } catch (error) {
            await opts.afterToolCall?.({ tool, error, untrusted });
            if (isCorrectedError(error)) {
              steeringNotes.push(error.steeringText);
              toolCalls.push({
                callId,
                name: tool.name,
                args: parsed.data,
                error,
                untrusted,
                steeringText: error.steeringText,
              });
              continue;
            }
            if (isRefusalError(error)) {
              toolCalls.push({
                callId,
                name: tool.name,
                args: parsed.data,
                error,
                untrusted,
              });
            }
            throw error;
          }
        }
      }

      return {
        text: textParts.join("\n"),
        turns,
        toolCalls,
        events,
        steeringNotes,
      };
    },
  };
}
