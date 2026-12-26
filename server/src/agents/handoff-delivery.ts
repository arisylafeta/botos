import {
  answeredBy,
  answerMessageId,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import { keepLease } from "@openbot/toolkit/lease";
import type { ThreadLock, TurnAdmission } from "@openbot/toolkit/ports";
import {
  observeDetachedRun,
  type PlatformRun,
  type StopRecorder,
} from "@openbot/toolkit/run-stop";
import { THREAD_LOCK_TTL_SECONDS } from "@openbot/toolkit/turn-types";
import type { AuditInitiator } from "../audit";
import {
  AgUiAbstractAgent,
  type AgUiAgent,
  type AgUiBaseEvent,
  AgUiEventType,
  type AgUiRunInput,
  type AgUiRunStream,
  createAgUiEventStream,
} from "../runtime/pi-agent";
import {
  acquireWhenFree,
  type ClonedHandoffFile,
  conversationOnly,
  type EventStream,
  type HandoffDelivery,
  type HandoffWork,
  inConversation,
  settled,
  ThreadBusyError,
} from "./handoff-types";

export { type ClonedHandoffFile, ThreadBusyError };

export type ThreadRunner = {
  run: (request: {
    threadId: string;
    agent: AgUiAgent;
    input: unknown;
    persistedInputMessages?: readonly unknown[];
    recordStop?: StopRecorder;
  }) => EventStream;
  stop?: (input: { threadId: string; runId: string }) => Promise<unknown>;
};

const RELAY_CONTEXT_MESSAGES = 6;
const LOCK_RENEW_EVERY_MS = 30_000;
const BUSY_WAIT_MS = 30_000;
const DEFAULT_DELIVERY_DEADLINE_MS = 5 * 60_000;

class SpokenAnswer extends AgUiAbstractAgent {
  constructor(
    private readonly answer: { botId: string; name: string; text: string },
  ) {
    super();
  }
  run(input: AgUiRunInput): AgUiRunStream {
    const messageId = answerMessageId(this.answer.botId, input.runId);
    const events: AgUiBaseEvent[] = [
      {
        type: AgUiEventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as AgUiBaseEvent,
      {
        type: AgUiEventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
        name: this.answer.name,
      } as AgUiBaseEvent,
      {
        type: AgUiEventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: this.answer.text,
      } as AgUiBaseEvent,
      { type: AgUiEventType.TEXT_MESSAGE_END, messageId } as AgUiBaseEvent,
      {
        type: AgUiEventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      } as AgUiBaseEvent,
    ];
    return createAgUiEventStream((obs) => {
      for (const ev of events) obs.next?.(ev);
      obs.complete?.();
    });
  }
}

export function createHandoffDelivery(options: {
  prepareRunInput?: (
    input: {
      threadId: string;
      runId: string;
      messages: unknown[];
      tools: never[];
      context: never[];
      state: object;
      forwardedProps: { openbotRun: string };
    },
    work: HandoffWork,
  ) => Promise<unknown>;
  recordStopFor?: (
    run: PlatformRun,
    holdsLock: () => boolean,
  ) => StopRecorder | undefined;
  onKnownStop?: (
    actorId: string,
    runId: string,
    reason: "cancelled",
  ) => Promise<void>;
  analyticsContextFor?: (
    run: { threadId: string; runId: string },
    work: HandoffWork,
  ) => Promise<Record<string, unknown> | undefined>;
  agentFor: (input: {
    actorId: string;
    botId: string;
    fromBotId: string;
    initiator?: AuditInitiator;
  }) => Promise<AgUiAgent | null>;
  history: (input: {
    threadId: string;
    actorId: string;
  }) => Promise<readonly unknown[]>;
  runner: ThreadRunner;
  lock: ThreadLock;
  mintThreadId: () => string;
  resolveTargetThread?: (
    work: HandoffWork,
  ) => Promise<{ threadId: string; channelId?: string }>;
  prepareInputAttachments?: (input: {
    work: HandoffWork;
    targetThreadId: string;
    targetChannelId: string;
    inputMessageId: string;
  }) => Promise<readonly ClonedHandoffFile[]>;
  announce?: (input: {
    actorId: string;
    threadId: string;
    agentId: string;
    text: string;
    answeredBy?: string;
  }) => Promise<void>;
  setBusy?: (input: { threadId: string; busy: boolean }) => Promise<void>;
  newRunId: () => string;
  deadlineMs?: number;
  busyWaitMs?: number;
  renewEveryMs?: number;
  lockLifetimeMs?: number;
  admission: TurnAdmission;
  botNames?: (
    botIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
}): HandoffDelivery {
  const {
    admission,
    agentFor,
    history,
    runner,
    lock,
    mintThreadId,
    resolveTargetThread,
    prepareInputAttachments,
    announce,
    setBusy,
    newRunId,
    botNames,
    deadlineMs = DEFAULT_DELIVERY_DEADLINE_MS,
    busyWaitMs = BUSY_WAIT_MS,
    renewEveryMs = LOCK_RENEW_EVERY_MS,
    lockLifetimeMs = THREAD_LOCK_TTL_SECONDS * 1000,
  } = options;

  return {
    async deliver({ work, message, shown, assertion }) {
      const paused = await admission({
        ownerUserId: work.actorId,
        agentId: work.toBotId,
        threadId: work.answerIn ?? undefined,
      });
      const spoken =
        work.answerIn && typeof work.answer === "string" && work.answer.trim()
          ? work.answer
          : null;
      const agent: AgUiAgent | null = spoken
        ? new SpokenAnswer({
            botId: work.fromBotId,
            name: work.fromName ?? work.fromBotId,
            text: spoken,
          })
        : await agentFor({
            actorId: work.actorId,
            botId: work.toBotId,
            fromBotId: work.fromBotId,
            ...(work.initiator ? { initiator: work.initiator } : {}),
          });
      if (!agent) {
        throw new Error(`${work.toBotId} could not be built for this run`);
      }

      const seen = { count: 0, last: "" };
      const said: string[] = [];
      let saying = "";
      type RunArgs = Parameters<AgUiAgent["runAgent"]>;
      const origRunAgent =
        typeof agent.runAgent === "function"
          ? agent.runAgent.bind(agent)
          : undefined;
      if (origRunAgent) {
        agent.runAgent = (input?: RunArgs[0], config?: RunArgs[1]) =>
          origRunAgent(input, {
            ...config,
            onEvent: (emitted) => {
              seen.count += 1;
              const ev = emitted?.event as
                | { type?: unknown; delta?: unknown }
                | undefined;
              const type = String(ev?.type ?? "");
              seen.last = type;
              if (type === "TEXT_MESSAGE_START") saying = "";
              if (type === "TEXT_MESSAGE_CONTENT")
                saying += String(ev?.delta ?? "");
              if (type === "TEXT_MESSAGE_END" && saying.trim().length > 0) {
                said.push(saying.trim());
              }
              return config?.onEvent?.(emitted);
            },
          });
      }

      const where: { threadId: string; channelId?: string } = work.answerIn
        ? { threadId: work.answerIn }
        : resolveTargetThread
          ? await resolveTargetThread(work)
          : { threadId: mintThreadId() };
      const lightsAsking = !work.answerIn;
      const lightsTarget =
        !work.answerIn &&
        Boolean(where.channelId) &&
        where.threadId !== work.threadId;
      if (lightsAsking)
        await setBusy?.({ threadId: work.threadId, busy: true }).catch(
          () => {},
        );
      if (lightsTarget)
        await setBusy?.({ threadId: where.threadId, busy: true }).catch(
          () => {},
        );
      const inputMsgId = work.answerIn
        ? undefined
        : handoffInputMessageId(work.fromBotId, work.runId);
      try {
        const prior = spoken
          ? []
          : conversationOnly(
              await history({ threadId: work.threadId, actorId: work.actorId }),
            ).filter(
              (t) =>
                !inputMsgId ||
                String((t as { id?: unknown }).id) !== inputMsgId,
            );
        const answerers = [
          ...new Set(
            prior
              .map((t) => answeredBy(String((t as { id?: unknown }).id)))
              .filter((id): id is string => id !== null),
          ),
        ];
        const names =
          !work.answerIn && answerers.length > 0 && botNames
            ? await botNames(answerers).catch(() => new Map<string, string>())
            : new Map<string, string>();
        const requested = { threadId: where.threadId, runId: newRunId() };
        const analyticsContext = await options
          .analyticsContextFor?.(requested, work)
          .catch(() => {
            console.warn(
              JSON.stringify({
                type: "product-telemetry",
                reason: "handoff_context_failed",
              }),
            );
            return undefined;
          });
        const held = await acquireWhenFree(
          () =>
            lock.acquire({
              ...requested,
              userId: work.actorId,
              agentId: work.toBotId,
              ...(analyticsContext ? { analyticsContext } : {}),
            }),
          busyWaitMs,
          paused,
        );
        if (!held) {
          throw new ThreadBusyError(
            `${where.threadId} is busy with another run; the hop will be tried again`,
          );
        }
        const runId = held.runId;
        const resolvedMsgId = inputMsgId ?? `handoff-${runId}`;
        const clonedFiles: readonly ClonedHandoffFile[] =
          !work.answerIn &&
          where.channelId &&
          inputMsgId &&
          prepareInputAttachments &&
          work.attachments?.length
            ? await prepareInputAttachments({
                work,
                targetThreadId: where.threadId,
                targetChannelId: where.channelId,
                inputMessageId: inputMsgId,
              })
            : [];
        const clonedBySource = new Map(clonedFiles.map((f) => [f.sourceId, f]));
        const asked = spoken
          ? []
          : work.answerIn
            ? [
                ...prior.slice(-RELAY_CONTEXT_MESSAGES),
                { id: `handoff-${runId}`, role: "user", content: message },
              ]
            : [
                {
                  id: resolvedMsgId,
                  role: "user",
                  content: inConversation(prior, work, message, names, {
                    stripForeignAttachments: Boolean(where.channelId),
                    clonedBySourceId: clonedBySource,
                    clonedFiles,
                  }),
                },
              ];
        agent.threadId = where.threadId;
        agent.setMessages(asked as Parameters<AgUiAgent["setMessages"]>[0]);
        const lockLost = new AbortController();
        const heartbeat = keepLease({
          renew: () => lock.renew({ threadId: where.threadId, runId }),
          everyMs: renewEveryMs,
          lifetimeMs: lockLifetimeMs,
          onLost: (err) => lockLost.abort(err),
        });
        let stoppingHere = false;
        const knownStop = () => {
          void options
            .onKnownStop?.(work.actorId, runId, "cancelled")
            .catch(() => {
              console.warn(
                JSON.stringify({
                  type: "product-telemetry",
                  reason: "stop_observation_failed",
                }),
              );
            });
        };
        observeDetachedRun(agent, () => stoppingHere, knownStop);
        const recordStop = options.recordStopFor?.(
          {
            threadId: where.threadId,
            runId,
            userId: work.actorId,
            agentId: work.toBotId,
          },
          () => !lockLost.signal.aborted,
        );
        try {
          const prepare = options.prepareRunInput ?? (async (inp) => inp);
          const prepared = await prepare(
            {
              threadId: where.threadId,
              runId,
              messages: asked,
              tools: [],
              context: [],
              state: {},
              forwardedProps: { openbotRun: assertion },
            },
            work,
          );
          await settled(
            runner.run({
              ...(recordStop ? { recordStop } : {}),
              threadId: where.threadId,
              agent,
              persistedInputMessages: shown
                ? [
                    {
                      id: resolvedMsgId,
                      role: "user",
                      content: shown,
                      ...(clonedFiles.length
                        ? {
                            files: clonedFiles.map((f) => ({
                              type: "file" as const,
                              mediaType: f.mimeType,
                              url: f.url,
                              filename: f.name,
                            })),
                          }
                        : {}),
                    },
                  ]
                : [],
              input: prepared,
            }),
            deadlineMs,
            AbortSignal.any([paused, lockLost.signal]),
            () => {
              stoppingHere = true;
              if (!lockLost.signal.aborted) knownStop();
              return runner
                .stop?.({ threadId: where.threadId, runId })
                .catch(() => undefined);
            },
            () =>
              `${work.toBotId} did not finish within ${Math.round(deadlineMs / 1000)}s ${
                seen.count === 0
                  ? "and never reached its model"
                  : `after ${seen.count} events, the last ${seen.last}`
              }`,
          );
          if (announce && said.length > 0) {
            await announce({
              actorId: work.actorId,
              threadId: where.threadId,
              agentId: work.toBotId,
              text: said.join("\n\n"),
              ...(spoken ? { answeredBy: work.fromBotId } : {}),
            }).catch(() => {});
          }
        } finally {
          heartbeat.stop();
          await lock
            .release({ threadId: where.threadId, runId })
            .catch(() => {});
        }
      } finally {
        if (lightsTarget)
          await setBusy?.({ threadId: where.threadId, busy: false }).catch(
            () => {},
          );
        if (lightsAsking)
          await setBusy?.({ threadId: work.threadId, busy: false }).catch(
            () => {},
          );
      }
      return { answer: said.length > 0 ? said.join("\n\n") : null };
    },
  };
}
