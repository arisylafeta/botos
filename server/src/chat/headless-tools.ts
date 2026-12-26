import { NOT_RUN_AFTER_FAILURE } from "@openbot/shared/approval-outcomes";
import { isDecisionTool } from "@openbot/shared/decision-tools";
import {
  calledTooEarly,
  drawnTooEarlyAnswer,
  isComputerCall,
} from "@openbot/shared/tool-steps";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import {
  AgUiAbstractAgent,
  type AgUiBaseEvent,
  type AgUiEventStream,
  AgUiEventType,
  type AgUiMessage,
  AgUiMiddleware,
  type AgUiRunFinishedEvent,
  type AgUiRunInput,
  type AgUiSubscription,
  type AgUiTool,
  type AgUiToolCall,
  type AuditInitiator,
  createEventStream,
  type HeadlessWaiting,
  withApprovalContext,
} from "@openbot/toolkit/turn";

export const RUN_ENDED_EARLY =
  "The Bot stopped before it finished answering. Try again.";

/** Client tools supplied by Supabots when the caller has no browser. */
export type HeadlessTool = {
  definition: AgUiTool;
  hidden?: boolean;
  concurrent?: boolean;
  component?: boolean;
  execute(
    args: unknown,
    context: { toolCallId: string; signal: AbortSignal },
  ): Promise<unknown>;
};

export { type HeadlessWaiting, OPENBOT_WAITING_METADATA };

/** A durable request remains open; continuing the Bot would invent a human answer. */
export class HeadlessToolSuspension extends Error {
  constructor(
    message: string,
    readonly waiting: HeadlessWaiting,
  ) {
    super(message);
    this.name = "HeadlessToolSuspension";
  }
}

const MAX_TOOL_SEGMENTS = 30;

/**
 * Executes AG-UI client tools inside a headless turn without RxJS or `@ag-ui/client`.
 */
export class HeadlessToolsMiddleware extends AgUiMiddleware {
  constructor(
    private readonly tools: HeadlessTool[],
    private readonly initiator?: AuditInitiator,
  ) {
    super();
    const names = tools.map((tool) => tool.definition.name);
    if (new Set(names).size !== names.length) {
      throw new Error("Headless tool names must be unique.");
    }
  }

  run(
    originalInput: AgUiRunInput,
    next: AgUiAbstractAgent,
  ): AgUiEventStream<AgUiBaseEvent> {
    return createEventStream((subscriber) => {
      const controller = new AbortController();
      const tools = new Map(
        this.tools.map((tool) => [tool.definition.name, tool]),
      );
      const callerOffers = new Set(
        originalInput.tools
          .map((tool) => tool.name)
          .filter((name) => !tools.has(name)),
      );
      const executed = new Set<string>();
      let subscription: AgUiSubscription | undefined;
      let started = false;

      const work = async () => {
        let request: AgUiRunInput = {
          ...originalInput,
          tools: [
            ...originalInput.tools.filter((tool) => !tools.has(tool.name)),
            ...this.tools
              .filter((tool) => !tool.hidden)
              .map((tool) => tool.definition),
          ],
        };
        for (let segment = 0; segment <= MAX_TOOL_SEGMENTS; segment += 1) {
          if (subscriber.closed) return;
          const historical = new Set(
            request.messages.flatMap((message) =>
              message.role === "assistant"
                ? (message.toolCalls ?? []).map((call) => call.id)
                : [],
            ),
          );
          const emitted = new Set<string>();
          let messages = request.messages;
          let state = request.state;
          let terminal: AgUiRunFinishedEvent | undefined;
          let failed = false;
          await new Promise<void>((resolve, reject) => {
            subscription = this.runNextWithState(
              request,
              new InvocationTransport(next, request),
            ).subscribe({
              next: ({
                event,
                messages: updatedMessages,
                state: updatedState,
              }) => {
                messages = updatedMessages;
                state = updatedState;
                if (event.type === AgUiEventType.TOOL_CALL_START) {
                  emitted.add(String(event.toolCallId));
                }
                if (event.type === AgUiEventType.MESSAGES_SNAPSHOT) {
                  for (const message of messages) {
                    if (message.role !== "assistant") continue;
                    for (const call of message.toolCalls ?? []) {
                      if (!historical.has(call.id)) emitted.add(call.id);
                    }
                  }
                }
                if (event.type === AgUiEventType.RUN_FINISHED) {
                  terminal = event as AgUiRunFinishedEvent;
                  return;
                }
                if (event.type === AgUiEventType.RUN_STARTED) {
                  if (started) return;
                  started = true;
                }
                if (event.type === AgUiEventType.RUN_ERROR) failed = true;
                subscriber.next?.(event);
              },
              error: reject,
              complete: resolve,
            });
          });
          if (subscriber.closed || failed) return;
          if (!terminal) throw new Error(RUN_ENDED_EARLY);
          const answered = new Set(
            messages.flatMap((message) =>
              message.role === "tool" ? [message.toolCallId] : [],
            ),
          );
          const pending: AgUiToolCall[] = messages.flatMap((message) =>
            message.role === "assistant"
              ? (message.toolCalls ?? []).filter(
                  (call) =>
                    emitted.has(call.id) &&
                    !historical.has(call.id) &&
                    !answered.has(call.id) &&
                    !executed.has(call.id),
                )
              : [],
          );
          const owned = pending.filter(
            (call) =>
              tools.has(call.function.name) ||
              (call.function.name.startsWith("computer_") &&
                !callerOffers.has(call.function.name)),
          );
          const forTheCaller = pending.filter((call) => !owned.includes(call));
          if (owned.length === 0) {
            if (
              pending.length > 0 &&
              forTheCaller.length === 0 &&
              terminal.outcome?.type !== "interrupt"
            ) {
              throw new Error(RUN_ENDED_EARLY);
            }
            subscriber.next?.(terminal);
            return;
          }
          if (segment === MAX_TOOL_SEGMENTS) {
            throw new Error(
              "The headless tool continuation limit was reached.",
            );
          }
          const results = new Map<string, string>();
          const runTool = async (call: AgUiToolCall, seen: AgUiMessage[]) => {
            const tool = tools.get(call.function.name);
            if (!tool) {
              throw new Error(
                `The tool ${call.function.name} is unavailable for this headless turn.`,
              );
            }
            const args: unknown = JSON.parse(call.function.arguments || "{}");
            const continuation = {
              runId: request.runId,
              threadId: request.threadId,
              toolCallId: call.id,
              toolName: call.function.name,
              args,
              messages: seen,
              state,
              context: request.context,
              forwardedProps: request.forwardedProps,
              initiator: this.initiator,
            };
            return withApprovalContext(continuation, () =>
              tool.execute(args, {
                toolCallId: call.id,
                signal: controller.signal,
              }),
            );
          };

          const early = new Map<string, Promise<unknown>>();
          for (const call of owned) {
            if (!tools.get(call.function.name)?.concurrent) continue;
            const startedCall = runTool(call, messages);
            startedCall.catch(() => undefined);
            early.set(call.id, startedCall);
          }
          const isComponent = (name: string) =>
            tools.get(name)?.component === true || isDecisionTool(name);
          const failedSteps = new Set<string>();
          for (const call of owned) {
            if (subscriber.closed) return;
            executed.add(call.id);
            let content: string;
            let error: string | undefined;
            const step = stepIdOf(messages, call.id);
            const computer = isComputerCall(call.function.name);
            const refusal = early.has(call.id)
              ? undefined
              : tools.get(call.function.name)?.component &&
                  calledTooEarly(messages, call.id, isComponent)
                ? drawnTooEarlyAnswer(call.function.name)
                : computer && step !== undefined && failedSteps.has(step)
                  ? NOT_RUN_AFTER_FAILURE
                  : undefined;
            try {
              if (refusal !== undefined) {
                content = refusal;
                error = refusal;
              } else {
                const result = await (early.get(call.id) ??
                  runTool(call, messages));
                content =
                  typeof result === "string" ? result : JSON.stringify(result);
                if (content === undefined) {
                  throw new Error(
                    `The tool ${call.function.name} returned no result.`,
                  );
                }
                if (computer && step !== undefined && failedOutcome(result)) {
                  failedSteps.add(step);
                }
              }
            } catch (failure) {
              if (failure instanceof HeadlessToolSuspension) {
                failure.waiting.continuation ??= {
                  runId: request.runId,
                  threadId: request.threadId,
                  toolCallId: call.id,
                  toolName: call.function.name,
                  args: JSON.parse(call.function.arguments || "{}"),
                  messages,
                  state,
                  context: request.context,
                  forwardedProps: request.forwardedProps,
                  initiator: this.initiator,
                };
                subscriber.next?.({
                  type: AgUiEventType.CUSTOM,
                  name: "openbot.headless.waiting",
                  value: {
                    ...failure.waiting,
                    message: failure.message,
                    toolCallId: call.id,
                  },
                });
                subscriber.next?.({
                  ...terminal,
                  outcome: {
                    type: "interrupt",
                    interrupts: [
                      {
                        id: call.id,
                        toolCallId: call.id,
                        reason: "human_input",
                        message: failure.message,
                        metadata: { openbotWaiting: failure.waiting },
                      },
                    ],
                  },
                });
                return;
              }
              error =
                failure instanceof Error ? failure.message : String(failure);
              content = JSON.stringify({ ok: false, error });
              if (computer && step !== undefined) failedSteps.add(step);
            }
            if (subscriber.closed) return;
            const message: AgUiMessage = {
              id: crypto.randomUUID(),
              role: "tool",
              toolCallId: call.id,
              content,
              ...(error ? { error } : {}),
            };
            messages = [...messages, message];
            results.set(call.id, content);
            subscriber.next?.({
              type: AgUiEventType.TOOL_CALL_RESULT,
              messageId: message.id,
              toolCallId: call.id,
              role: "tool",
              content,
            });
          }
          const interrupts =
            terminal.outcome?.type === "interrupt"
              ? terminal.outcome.interrupts
              : [];
          const unresolved = interrupts.filter(
            (interrupt) => !results.has(interrupt.toolCallId ?? interrupt.id),
          );
          if (forTheCaller.length > 0 || unresolved.length > 0) {
            subscriber.next?.(
              unresolved.length > 0
                ? {
                    ...terminal,
                    outcome: { type: "interrupt", interrupts: unresolved },
                  }
                : terminal,
            );
            return;
          }
          request = {
            ...request,
            messages,
            state,
            resume:
              interrupts.length > 0
                ? interrupts.map((interrupt) => ({
                    interruptId: interrupt.id,
                    status: "resolved" as const,
                    payload: results.get(interrupt.toolCallId ?? interrupt.id),
                  }))
                : undefined,
          };
        }
      };

      work().then(
        () => subscriber.complete?.(),
        (error: unknown) => {
          if (subscriber.closed) return;
          subscriber.next?.({
            type: AgUiEventType.RUN_ERROR,
            code: "OPENBOT_HEADLESS_TOOL_ERROR",
            message: error instanceof Error ? error.message : String(error),
          });
          subscriber.complete?.();
        },
      );
      return () => {
        controller.abort();
        subscription?.unsubscribe();
      };
    });
  }
}

function stepIdOf(
  messages: readonly AgUiMessage[],
  toolCallId: string,
): string | undefined {
  return messages.find(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.id === toolCallId),
  )?.id;
}

function failedOutcome(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { ok?: unknown }).ok === false
  );
}

class InvocationTransport extends AgUiAbstractAgent {
  constructor(
    private readonly transport: AgUiAbstractAgent,
    input: AgUiRunInput,
  ) {
    super({ initialMessages: input.messages, initialState: input.state });
  }
  run(input: AgUiRunInput): AgUiEventStream<AgUiBaseEvent> {
    return this.transport.run(input);
  }
}
