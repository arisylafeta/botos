import {
  type AgUiBaseEvent,
  type AgUiContextItem,
  AgUiEventType,
  type AgUiInterrupt,
  type AgUiMessage,
  type AgUiResumeEntry,
  type AgUiRunFinishedEvent,
  type AgUiRunInput,
  type AgUiTool,
  applyAgUiEvent,
} from "./stream-types";

export * from "./stream-types";

export interface AgUiSubscription {
  readonly closed: boolean;
  unsubscribe(): void;
}

export interface AgUiObserver<T = AgUiBaseEvent> {
  closed?: boolean;
  next?: (value: T) => void;
  error?: (err: unknown) => void;
  complete?: () => void;
  add?: (teardown: AgUiSubscription | (() => void)) => void;
}

export interface AgUiEventStream<T = AgUiBaseEvent> {
  subscribe(
    observer?: AgUiObserver<T> | ((value: T) => void),
    error?: (err: unknown) => void,
    complete?: () => void,
  ): AgUiSubscription;
  [Symbol.asyncIterator](): AsyncIterator<T>;
}

export type StreamSubscribeFn<T> = (observer: AgUiObserver<T>) => unknown;

export function createEventStream<T>(
  subscribeFn: StreamSubscribeFn<T>,
): AgUiEventStream<T> {
  const subscribe: AgUiEventStream<T>["subscribe"] = (
    observerOrNext,
    errorFn,
    completeFn,
  ) => {
    const obsObj =
      observerOrNext && typeof observerOrNext === "object"
        ? observerOrNext
        : undefined;
    const sink: AgUiObserver<T> =
      typeof observerOrNext === "function"
        ? { next: observerOrNext, error: errorFn, complete: completeFn }
        : (obsObj ?? {});
    let closed = false;
    const teardowns: Array<() => void> = [];
    const runTeardowns = () => {
      for (const fn of teardowns.splice(0)) {
        try {
          fn();
        } catch {}
      }
    };
    const addTeardown = (td: AgUiSubscription | (() => void)) => {
      const fn = typeof td === "function" ? td : () => td.unsubscribe();
      if (closed) {
        try {
          fn();
        } catch {}
      } else {
        teardowns.push(fn);
      }
    };
    const sub: AgUiSubscription = {
      get closed() {
        return closed;
      },
      unsubscribe() {
        if (closed) return;
        closed = true;
        runTeardowns();
      },
    };
    obsObj?.add?.(sub);
    try {
      const cleanup = subscribeFn({
        get closed() {
          return closed || Boolean(obsObj?.closed);
        },
        next(value) {
          if (closed || obsObj?.closed) return;
          sink.next?.(value);
          if (obsObj?.closed) sub.unsubscribe();
        },
        error(err) {
          if (closed) return;
          closed = true;
          runTeardowns();
          sink.error?.(err);
        },
        complete() {
          if (closed) return;
          closed = true;
          runTeardowns();
          sink.complete?.();
        },
        add: addTeardown,
      });
      if (typeof cleanup === "function") {
        addTeardown(() => {
          cleanup();
        });
      } else if (
        cleanup &&
        typeof cleanup === "object" &&
        "unsubscribe" in cleanup &&
        typeof cleanup.unsubscribe === "function"
      ) {
        const unsub = cleanup.unsubscribe.bind(cleanup);
        addTeardown(() => {
          unsub();
        });
      }
    } catch (err) {
      if (!closed) {
        closed = true;
        runTeardowns();
        sink.error?.(err);
      }
    }
    return sub;
  };

  return {
    subscribe,
    async *[Symbol.asyncIterator]() {
      const queue: T[] = [];
      let done = false;
      let failure: unknown = null;
      let hasFailure = false;
      let wake: (() => void) | null = null;
      const notify = () => {
        const fn = wake;
        wake = null;
        fn?.();
      };
      const sub = subscribe({
        next(value) {
          queue.push(value);
          notify();
        },
        error(err) {
          failure = err;
          hasFailure = true;
          done = true;
          notify();
        },
        complete() {
          done = true;
          notify();
        },
      });
      try {
        for (;;) {
          while (queue.length > 0) {
            const item = queue.shift();
            if (item !== undefined) yield item;
          }
          if (hasFailure) throw failure;
          if (done) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        sub.unsubscribe();
      }
    },
  };
}

export interface AgUiAgentConfig {
  agentId?: string;
  description?: string;
  threadId?: string;
  initialMessages?: AgUiMessage[];
  initialState?: unknown;
  debug?: unknown;
}

export interface AgUiRunParameters {
  runId?: string;
  tools?: AgUiTool[];
  context?: AgUiContextItem[];
  forwardedProps?: unknown;
  resume?: AgUiResumeEntry[];
}

export interface AgUiSubscriberEventParams {
  event: AgUiBaseEvent;
  messages: AgUiMessage[];
  state: unknown;
  agent: AgUiAbstractAgent;
  input: AgUiRunInput;
}

export type AgUiSubscriberEventCallback = (
  params: AgUiSubscriberEventParams,
) => void | Promise<void>;

export interface AgUiAgentSubscriber {
  onEvent?: AgUiSubscriberEventCallback;
  onRunStartedEvent?: AgUiSubscriberEventCallback;
  onRunFinishedEvent?: AgUiSubscriberEventCallback;
  onRunErrorEvent?: AgUiSubscriberEventCallback;
  onTextMessageStartEvent?: AgUiSubscriberEventCallback;
  onTextMessageContentEvent?: AgUiSubscriberEventCallback;
  onTextMessageEndEvent?: AgUiSubscriberEventCallback;
  onReasoningMessageContentEvent?: AgUiSubscriberEventCallback;
  onToolCallStartEvent?: AgUiSubscriberEventCallback;
  onToolCallArgsEvent?: AgUiSubscriberEventCallback;
  onToolCallEndEvent?: AgUiSubscriberEventCallback;
  onToolCallResultEvent?: AgUiSubscriberEventCallback;
  onCustomEvent?: AgUiSubscriberEventCallback;
  onRunFailed?: (params: {
    error: Error;
    messages: AgUiMessage[];
    state: unknown;
    agent: AgUiAbstractAgent;
    input: AgUiRunInput;
  }) => void | Promise<void>;
}

type SubscriberEventKey = Exclude<
  keyof AgUiAgentSubscriber,
  "onEvent" | "onRunFailed"
>;

const SUBSCRIBER_EVENT_KEYS: Partial<Record<string, SubscriberEventKey>> = {
  [AgUiEventType.RUN_STARTED]: "onRunStartedEvent",
  [AgUiEventType.RUN_FINISHED]: "onRunFinishedEvent",
  [AgUiEventType.RUN_ERROR]: "onRunErrorEvent",
  [AgUiEventType.TEXT_MESSAGE_START]: "onTextMessageStartEvent",
  [AgUiEventType.TEXT_MESSAGE_CONTENT]: "onTextMessageContentEvent",
  [AgUiEventType.TEXT_MESSAGE_END]: "onTextMessageEndEvent",
  [AgUiEventType.REASONING_MESSAGE_CONTENT]: "onReasoningMessageContentEvent",
  [AgUiEventType.TOOL_CALL_START]: "onToolCallStartEvent",
  [AgUiEventType.TOOL_CALL_ARGS]: "onToolCallArgsEvent",
  [AgUiEventType.TOOL_CALL_END]: "onToolCallEndEvent",
  [AgUiEventType.TOOL_CALL_RESULT]: "onToolCallResultEvent",
  [AgUiEventType.CUSTOM]: "onCustomEvent",
};

export interface AgUiRunAgentResult {
  result: unknown;
  newMessages: AgUiMessage[];
}

export type AgUiMiddlewareFunction = (
  input: AgUiRunInput,
  next: AgUiAbstractAgent,
) => AgUiEventStream<AgUiBaseEvent>;

export abstract class AgUiMiddleware {
  abstract run(
    input: AgUiRunInput,
    next: AgUiAbstractAgent,
  ): AgUiEventStream<AgUiBaseEvent>;

  protected runNext(
    input: AgUiRunInput,
    next: AgUiAbstractAgent,
  ): AgUiEventStream<AgUiBaseEvent> {
    return next.run(input);
  }

  protected runNextWithState(
    input: AgUiRunInput,
    next: AgUiAbstractAgent,
  ): AgUiEventStream<{
    event: AgUiBaseEvent;
    messages: AgUiMessage[];
    state: unknown;
  }> {
    return createEventStream((observer) => {
      let messages = [...input.messages];
      let state = input.state;
      const sub = next.run(input).subscribe({
        next(event) {
          const updated = applyAgUiEvent(event, messages, state);
          messages = updated.messages;
          state = updated.state;
          observer.next?.({ event, messages, state });
        },
        error(err) {
          observer.error?.(err);
        },
        complete() {
          observer.complete?.();
        },
      });
      return () => sub.unsubscribe();
    });
  }
}

export abstract class AgUiAbstractAgent {
  agentId?: string;
  description: string;
  threadId: string;
  messages: AgUiMessage[];
  state: unknown;
  debug: unknown;
  subscribers: AgUiAgentSubscriber[] = [];
  isRunning = false;
  pendingInterrupts: AgUiInterrupt[] = [];
  protected middlewares: Array<AgUiMiddleware | AgUiMiddlewareFunction> = [];
  private activeSubscription?: AgUiSubscription;
  private detachActive?: () => void;

  constructor(config: AgUiAgentConfig = {}) {
    this.agentId = config.agentId;
    this.description = config.description ?? "";
    this.threadId = config.threadId ?? crypto.randomUUID();
    this.messages = [...(config.initialMessages ?? [])];
    this.state = config.initialState ?? {};
    this.debug = config.debug;
  }

  subscribe(subscriber: AgUiAgentSubscriber): { unsubscribe: () => void } {
    this.subscribers.push(subscriber);
    return {
      unsubscribe: () => {
        const idx = this.subscribers.indexOf(subscriber);
        if (idx >= 0) this.subscribers.splice(idx, 1);
      },
    };
  }

  use(...middlewares: Array<AgUiMiddleware | AgUiMiddlewareFunction>): this {
    this.middlewares.push(...middlewares);
    return this;
  }

  addMessage(message: AgUiMessage): void {
    this.messages.push(message);
  }

  addMessages(messages: AgUiMessage[]): void {
    this.messages.push(...messages);
  }

  setMessages(messages: AgUiMessage[]): void {
    this.messages = [...messages];
  }

  setState(state: unknown): void {
    this.state = state;
  }

  abortRun(): void {
    this.activeSubscription?.unsubscribe();
    this.activeSubscription = undefined;
  }

  async detachActiveRun(): Promise<void> {
    this.activeSubscription?.unsubscribe();
    this.activeSubscription = undefined;
    this.detachActive?.();
    this.detachActive = undefined;
  }

  clone(): AgUiAbstractAgent {
    throw new Error("clone() must be implemented by subclasses.");
  }

  abstract run(input: AgUiRunInput): AgUiEventStream<AgUiBaseEvent>;

  async runAgent(
    parameters: AgUiRunParameters = {},
    subscriber?: AgUiAgentSubscriber,
  ): Promise<AgUiRunAgentResult> {
    const initialCount = this.messages.length;
    const input: AgUiRunInput = {
      threadId: this.threadId,
      runId: parameters.runId ?? crypto.randomUUID(),
      messages: [...this.messages],
      state: this.state,
      tools: parameters.tools ?? [],
      context: parameters.context ?? [],
      forwardedProps: parameters.forwardedProps ?? {},
      ...(parameters.resume ? { resume: parameters.resume } : {}),
    };
    const allSubscribers = subscriber
      ? [...this.subscribers, subscriber]
      : [...this.subscribers];
    let head: AgUiAbstractAgent = this;
    for (let i = this.middlewares.length - 1; i >= 0; i -= 1) {
      const mw = this.middlewares[i];
      if (mw) head = new MiddlewareAgentLink(mw, head);
    }

    this.isRunning = true;
    let finalResult: unknown;
    try {
      await new Promise<void>((resolve, reject) => {
        this.detachActive = () => resolve();
        const sub = head.run(input).subscribe({
          next: (event) => {
            const updated = applyAgUiEvent(event, this.messages, this.state);
            this.messages = updated.messages;
            this.state = updated.state;
            if (event.type === AgUiEventType.RUN_FINISHED) {
              const finished = event as AgUiRunFinishedEvent;
              finalResult = finished.result;
              this.pendingInterrupts =
                finished.outcome?.type === "interrupt"
                  ? [...finished.outcome.interrupts]
                  : [];
            }
            const params: AgUiSubscriberEventParams = {
              event,
              messages: this.messages,
              state: this.state,
              agent: this,
              input,
            };
            const specificKey = SUBSCRIBER_EVENT_KEYS[event.type];
            for (const s of allSubscribers) {
              void s.onEvent?.(params);
              if (specificKey) void s[specificKey]?.(params);
            }
          },
          error: (err) => {
            const error = err instanceof Error ? err : new Error(String(err));
            for (const s of allSubscribers) {
              void s.onRunFailed?.({
                error,
                messages: this.messages,
                state: this.state,
                agent: this,
                input,
              });
            }
            reject(err);
          },
          complete: () => resolve(),
        });
        this.activeSubscription = sub;
      });
    } finally {
      this.isRunning = false;
      this.activeSubscription = undefined;
      this.detachActive = undefined;
    }
    return {
      result: finalResult,
      newMessages: this.messages.slice(initialCount),
    };
  }
}

class MiddlewareAgentLink extends AgUiAbstractAgent {
  constructor(
    private readonly middleware: AgUiMiddleware | AgUiMiddlewareFunction,
    private readonly next: AgUiAbstractAgent,
  ) {
    super({
      agentId: next.agentId,
      description: next.description,
      threadId: next.threadId,
      initialMessages: next.messages,
      initialState: next.state,
    });
  }
  run(input: AgUiRunInput): AgUiEventStream<AgUiBaseEvent> {
    return typeof this.middleware === "function"
      ? this.middleware(input, this.next)
      : this.middleware.run(input, this.next);
  }
}
