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
  type ToolInput,
  type ToolResult,
  type VerifiedOrgScope,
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
export interface ExecutableTool<D = Record<string, never>> {
  readonly name: string;
  readonly label: string;
  readonly toolset: string;
  readonly access: ToolAccessPreset;
  readonly deferred: boolean;
  readonly annotations: Readonly<ToolAnnotations>;
  readonly executionMode: ToolExecutionMode;
  readonly dataTrust: ToolDataTrust;
  readonly input: ToolInput;
  execute(
    args: Readonly<Record<string, unknown>>,
    ctx: ToolContext<D>,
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
export interface TestAgentOptions<D = Record<string, never>> {
  readonly tools?: readonly ExecutableTool<D>[];
  readonly scope?: VerifiedOrgScope;
  readonly deps?: D;
  readonly safeFetch?: SafeFetchFn;
  readonly script?: readonly FauxTurnScript[];
  readonly maxTurns?: number;
  readonly beforeToolCall?: (call: {
    readonly tool: ExecutableTool<D>;
    readonly args: Readonly<Record<string, unknown>>;
    readonly scope: VerifiedOrgScope;
  }) => Promise<void> | void;
  readonly afterToolCall?: (event: {
    readonly tool: ExecutableTool<D>;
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

let nextRegId = 1;
const fauxStack: { readonly id: number; readonly turns: FauxTurnScript[] }[] =
  [];

export function registerFauxProvider(
  script: readonly FauxTurnScript[],
): FauxProviderHandle {
  const entry = { id: nextRegId++, turns: [...script] };
  fauxStack.push(entry);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const idx = fauxStack.findIndex((i) => i.id === entry.id);
    if (idx >= 0) fauxStack.splice(idx, 1);
  };
  return {
    remaining: () => entry.turns.length,
    dispose,
    [Symbol.dispose]: dispose,
  };
}

export function createTestOrgScope(
  overrides: Partial<{
    orgId: string;
    actorId: string;
    role: "admin" | "user";
  }> = {},
): VerifiedOrgScope {
  return brandOrgScope({
    orgId: overrides.orgId ?? "org-test",
    actorId: overrides.actorId ?? "user-test",
    role: overrides.role ?? "user",
  });
}

export function createOfflineSafeFetch(
  routes: Readonly<
    Record<string, Response | (() => Response | Promise<Response>)>
  > = {},
): SafeFetchFn {
  return async (url) => {
    const key = typeof url === "string" ? url : url.toString();
    const handler = routes[key];
    if (!handler)
      throw new Error(`Offline test blocked unmocked fetch to "${key}".`);
    return typeof handler === "function" ? handler() : handler.clone();
  };
}

export function asExecutableTool<I extends ToolInput, D, R>(
  tool: Readonly<CompiledToolSpec<I, D, R>>,
): ExecutableTool<D> {
  return {
    ...tool,
    execute: (rawArgs, ctx) => tool.execute(tool.input.parse(rawArgs), ctx),
  };
}

const EMPTY_DEPS: Record<string, never> = Object.freeze({});

export function createTestAgent<D = Record<string, never>>(
  opts: TestAgentOptions<D> = {},
): TestAgentHandle {
  const toolMap = new Map<string, ExecutableTool<D>>();
  for (const t of opts.tools ?? []) {
    if (toolMap.has(t.name))
      throw new Error(`Duplicate test tool "${t.name}".`);
    toolMap.set(t.name, t);
  }
  const scope = opts.scope ?? createTestOrgScope();
  const safeFetch = opts.safeFetch ?? createOfflineSafeFetch();
  const maxTurns = opts.maxTurns ?? 10;
  const localQueue = opts.script ? [...opts.script] : null;
  const deps = opts.deps ?? (EMPTY_DEPS as D);
  const nextTurn = () =>
    localQueue
      ? localQueue.shift()
      : fauxStack[fauxStack.length - 1]?.turns.shift();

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
        if (!turn.toolCalls?.length) break;

        for (const [i, call] of turn.toolCalls.entries()) {
          const callId = call.id ?? `call_${turns}_${i + 1}`;
          const tool = toolMap.get(call.name);
          if (!tool) throw new Error(`Unknown test tool "${call.name}".`);
          const parsed = tool.input.safeParse(call.args);
          if (!parsed.success)
            throw new Error(
              `Invalid arguments for "${call.name}": ${parsed.error.message}`,
            );
          const untrusted = tool.dataTrust === "external-untrusted";
          const ctx: ToolContext<D> = {
            scope,
            signal,
            deps,
            safeFetch,
            emitCustomEvent: (name, value) => events.push({ name, value }),
          };
          const base = {
            callId,
            name: tool.name,
            args: parsed.data,
            untrusted,
          };
          try {
            await opts.beforeToolCall?.({ tool, args: parsed.data, scope });
            const result = await tool.execute(parsed.data, ctx);
            await opts.afterToolCall?.({ tool, result, untrusted });
            toolCalls.push({ ...base, result });
          } catch (error) {
            await opts.afterToolCall?.({ tool, error, untrusted });
            if (isCorrectedError(error)) {
              steeringNotes.push(error.steeringText);
              toolCalls.push({
                ...base,
                error,
                steeringText: error.steeringText,
              });
              continue;
            }
            if (isRefusalError(error)) toolCalls.push({ ...base, error });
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
