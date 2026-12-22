import { randomUUID } from "node:crypto";
import type { BaseEvent, RunAgentInput } from "@ag-ui/client";
import {
  answerMessageId,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import { workOwner } from "@openbot/shared/work-owner";
import { eq, inArray } from "drizzle-orm";
import { Observable } from "rxjs";
import { type AuditStore, handoffInitiator } from "../audit";
import { cloneAttachmentsToChannel } from "../channels/attachments";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import type { ThreadIdentity } from "../channels/thread-identity";
import { streamAgentEvents } from "../chat/headless-turn";
import { toAgUiMessages } from "../chat/pause-tools";
import { runChannelTurn } from "../chat/runner";
import { type ChatStore, RunAlreadyActiveError } from "../chat/store";
import type { StreamBus } from "../chat/stream-bus";
import type {
  ChannelMessageFilePart,
  ChannelMessagePart,
  ChannelMessageRole,
  RunContext,
} from "../chat/types";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  channels,
  groupBotThreads,
  intelligenceChannelMappings,
} from "../db/schema";
import type { ProductTelemetry } from "../telemetry/product";
import {
  productHandoffAnalyticsContext,
  productHandoffInput,
} from "../telemetry/product-boundaries";
import { repeatAfterEach } from "../work/loop";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "../work/queue";
import { HANDOFF_KIND } from "./handoff";
import { createHandoffDelivery } from "./handoff-delivery";
import { createHandoffRunner, type HandoffWork } from "./handoff-runner";
import { signHandoffDeliveryRun } from "./handoff-signing";
import type { AgentActor } from "./profile-types";
import { serverTurnAdmission } from "./turn-admission";

/**
 * Why a hop waiting on its busy conversation has nowhere left to go, read from this deployment's
 * own rows, or null while it does.
 *
 * Only a hop that answers in a conversation (`answerIn`) waits on one. Gone means positively gone:
 * the Bot that would speak was deleted, or the conversation the thread belongs to was. A thread this
 * cannot place is waited for, since a lock nobody renews lapses on its own within two minutes.
 */
export function answerGoneFrom(database: Database) {
  return async (work: HandoffWork): Promise<string | null> => {
    const threadId = work.answerIn;
    if (!threadId) return null;
    const [bot] = await database
      .select({ deletedAt: agentProfiles.deletedAt })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, work.toBotId))
      .limit(1);
    if (bot?.deletedAt) return "the Bot it was to speak as was deleted";
    const [direct] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(intelligenceChannelMappings)
      .innerJoin(
        channels,
        eq(channels.id, intelligenceChannelMappings.channelId),
      )
      .where(eq(intelligenceChannelMappings.threadId, threadId))
      .limit(1);
    const [group] = direct
      ? []
      : await database
          .select({ deletedAt: channels.deletedAt })
          .from(groupBotThreads)
          .innerJoin(channels, eq(channels.id, groupBotThreads.channelId))
          .where(eq(groupBotThreads.threadId, threadId))
          .limit(1);
    if ((direct ?? group)?.deletedAt)
      return "the conversation it was going to was deleted";
    return null;
  };
}

/**
 * The display names of these Bots, by id, read from this deployment's own rows. A Bot that is gone
 * is left out, and the caller says "another Bot" for it.
 */
export function botNamesFrom(database: Database) {
  return async (
    botIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> =>
    new Map(
      (
        await database
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .where(inArray(agents.id, [...botIds]))
      ).map((row) => [row.id, row.name]),
    );
}

/**
 * Handing work between Bots, started on this replica: the runner that claims hops, the delivery
 * that runs the addressed Bot, and the loop and queue wake-up that drive them.
 *
 * Moved out of index.ts verbatim. Returns the queue's wake-up listener, which index.ts holds so its
 * shutdown can give the connection back. Called only where handing work between Bots is on.
 */
export async function startHandoffDelivery(deps: {
  productTelemetry?: ProductTelemetry;
  config: DeploymentConfig;
  database: Database;
  bootAuditStore: AuditStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  copilotRuntime: {
    agentFor: (input: {
      actor: AgentActor;
      botId: string;
      initiator?: import("../audit").AuditInitiator;
      depth?: number;
    }) => Promise<import("@ag-ui/client").AbstractAgent>;
  };
  chatStore: ChatStore;
  chatStreamBus: StreamBus;
  chatWorkerId: string;
  threadIdentity: ThreadIdentity;
  groupConversations: GroupConversations;
  channelStore: ChannelStore;
}): Promise<WorkOfferedListener> {
  const {
    config,
    database,
    bootAuditStore,
    actorFor,
    copilotRuntime,
    chatStore,
    chatStreamBus,
    chatWorkerId,
    threadIdentity,
    groupConversations,
    channelStore,
  } = deps;
  const productTelemetry = deps.productTelemetry;
  const workByRunId = new Map<string, HandoffWork>();
  const runner = createHandoffRunner({
    queue: createWorkQueue(database),
    owner: workOwner("handoff"),
    auditStore: bootAuditStore,
    /*
     * The signed statement of the run the addressed Bot is about to start, carrying how deep the
     * chain has gone. Minted here, where the key lives, and one deeper than the run that asked.
     */
    sign: (work, claim) =>
      signHandoffDeliveryRun(work, config.keyEncryptionKey, undefined, claim),
    // The asking conversation, told what it is waiting on once the queue has moved for a hop.
    onSettled: (work) => channelStore.signalWork(work.threadId),
    answerGone: answerGoneFrom(database),
    delivery: createHandoffDelivery({
      prepareRunInput: async (input, work) => {
        workByRunId.set(input.runId, work);
        return productTelemetry
          ? productHandoffInput(
              productTelemetry,
              input,
              work.actorId,
              work.runId,
            )
          : input;
      },
      ...(productTelemetry
        ? {
            onKnownStop: productTelemetry.stopKnown,
            analyticsContextFor: (run, work) =>
              productHandoffAnalyticsContext(
                productTelemetry,
                run,
                work.actorId,
                work.runId,
              ),
          }
        : {}),
      admission: serverTurnAdmission,
      /*
       * Built as the person, WITH THEIR ROLE. The desk resolved it to decide the hop was allowed; a
       * delivery that then rebuilt them as an ordinary user could not find the Bot the desk had just
       * agreed to, and the person was told it never answered.
       */
      agentFor: async ({ actorId, botId, fromBotId, initiator }) => {
        const actor = await actorFor(actorId).catch(() => null);
        if (!actor) {
          throw new Error(
            "who this is for could not be confirmed, so the Bot was not run",
          );
        }
        return copilotRuntime.agentFor({
          actor,
          botId,
          initiator: handoffInitiator(fromBotId, initiator),
        });
      },
      history: async ({ threadId }) =>
        toAgUiMessages(await chatStore.listMessages(threadId)),
      lock: {
        acquire: async ({ threadId, runId, userId, agentId }) => {
          try {
            const started = await chatStore.startRun({
              id: runId,
              threadId,
              agentId,
              actorUserId: userId,
              workerId: chatWorkerId,
            });
            return { runId: started.id };
          } catch (error) {
            if (error instanceof RunAlreadyActiveError) return null;
            throw error;
          }
        },
        renew: async ({ runId }) => {
          const ok = await chatStore.heartbeatRun(runId, chatWorkerId);
          if (!ok) {
            const err = new Error(
              "Handoff run lock is no longer held.",
            ) as Error & {
              status: number;
            };
            err.name = "PlatformRequestError";
            err.status = 409;
            throw err;
          }
        },
        release: async ({ runId }) => {
          await chatStore
            .finishRunCas(runId, "failed", "Released before run finished.")
            .catch(() => {});
        },
      },
      /*
       * A scratch thread of the addressed Bot's own, one per hop.
       *
       * An Intelligence thread has exactly one agent, so a second Bot cannot answer inside the first
       * Bot's conversation however it asks. Its turn runs here instead, unmapped to any channel, and
       * what it said comes back to the conversation that asked through the relay, written there
       * word for word as its own message. Minted with the deployment's own identity, like every
       * thread this deployment starts.
       */
      mintThreadId: () => threadIdentity.mint(),
      /*
       * Resolve Bot B's real direct channel with `actorId` via the advisory-locked
       * `channelStore.direct(actor, work.toBotId)` so both Bot A's and Bot B's real chats
       * record the exchange in `channel_messages` (instead of an unmapped scratch thread).
       */
      resolveTargetThread: async (work) => {
        const actor = await actorFor(work.actorId);
        const channel = await channelStore.direct(actor, work.toBotId);
        return { threadId: channel.threadId, channelId: channel.id };
      },
      /*
       * Copy-on-handoff attachments, idempotent on `inputMessageId`: if a prior attempt already
       * persisted `bot-handoff:<fromBotId>:<runId>` in Bot B's thread, reuse its existing file
       * parts instead of re-cloning rows.
       */
      prepareInputAttachments: async ({
        work,
        targetThreadId,
        targetChannelId,
        inputMessageId,
      }) => {
        const existingMessages = await chatStore.listMessages(targetThreadId);
        const existingInput = existingMessages.find(
          (msg) => msg.id === inputMessageId,
        );
        if (existingInput) {
          return existingInput.parts
            .filter(
              (part): part is ChannelMessageFilePart => part.type === "file",
            )
            .map((part) => {
              const id = part.url.replace(/^\/api\/attachments\//, "");
              return {
                id,
                sourceId: id,
                name: part.filename ?? "Attachment",
                mimeType: part.mediaType,
                sizeBytes: 0,
                url: part.url,
              };
            });
        }
        return await cloneAttachmentsToChannel(
          database,
          {
            actorId: work.actorId,
            sourceThreadId: work.threadId,
            targetChannelId,
          },
          work.attachments ?? [],
        );
      },
      /*
       * The roster, told that a forward hop or relayed answer landed. Mapped direct channels emit
       * clean channel activity; only unmapped group bot threads fall into `announceHandoff`.
       */
      announce: async (input) => {
        const [mapped] = await database
          .select({ channelId: intelligenceChannelMappings.channelId })
          .from(intelligenceChannelMappings)
          .where(eq(intelligenceChannelMappings.threadId, input.threadId))
          .limit(1);
        // A Bot's group thread maps to no channel; its answer goes to the shared transcript, marked
        // as the answering Bot's rather than the thread's own.
        if (!mapped) {
          await groupConversations.announceHandoff({
            threadId: input.threadId,
            actorId: input.actorId,
            agentId: input.answeredBy ?? input.agentId,
            text: input.text,
          });
          return;
        }
        const actor = await actorFor(input.actorId).catch(() => null);
        if (!actor) return;
        await channelStore.recordActivity(actor, mapped.channelId, {
          text: input.text,
          agentId: input.answeredBy ?? input.agentId,
          at: new Date(),
        });
      },
      // The asking conversation shown as working while a hop runs in it. Keyed by thread, resolved
      // to its channel by the store; a scratch thread maps to none and signals nowhere.
      setBusy: (input) => channelStore.signalBusy(input.threadId, input.busy),
      // Who answered, for another Bot's answer in the conversation a forward hop quotes.
      botNames: botNamesFrom(database),
      newRunId: () => randomUUID(),
      // Unified Pi + Postgres + StreamBus turn pipeline for bot-to-bot handoffs.
      runner: {
        run: ({ threadId, agent, input, persistedInputMessages }) => {
          const runInput = input as RunAgentInput;
          const runId = runInput.runId;
          const work = workByRunId.get(runId);
          workByRunId.delete(runId);
          const rawInitiator = handoffInitiator(
            work?.fromBotId ?? "unknown",
            work?.initiator,
          );
          const initiator: Extract<
            RunContext,
            { kind: "handoff" }
          >["initiator"] =
            rawInitiator.kind === "handoff"
              ? rawInitiator
              : {
                  kind: "handoff",
                  id: work?.fromBotId ?? "unknown",
                  origin: rawInitiator,
                };
          const ctx: RunContext = {
            kind: "handoff",
            threadId,
            agentId: work?.toBotId ?? agent.agentId ?? "unknown",
            fromAgentId: work?.fromBotId ?? "unknown",
            handoffDepth: work?.depth ?? 1,
            sourceThreadId: work?.threadId ?? threadId,
            sourceRunId: work?.runId,
            parentRunId: work?.runId,
            actorUserId: work?.actorId ?? null,
            initiator,
            ...(work?.initiator ? { origin: work.initiator } : {}),
          };

          return new Observable<BaseEvent>((subscriber) => {
            const abortController = new AbortController();
            void (async () => {
              const inputMsgId =
                work && !work.answerIn
                  ? handoffInputMessageId(work.fromBotId, work.runId)
                  : undefined;
              const isSpokenRelay = Boolean(
                work?.answerIn &&
                  typeof work.answer === "string" &&
                  work.answer.trim(),
              );
              let priorRecords = await chatStore.listMessages(threadId);
              const existingIds = new Set(priorRecords.map((msg) => msg.id));
              let appendedAny = false;
              if (persistedInputMessages?.length) {
                for (const raw of persistedInputMessages) {
                  if (!raw || typeof raw !== "object") continue;
                  const msg = raw as {
                    id?: unknown;
                    role?: unknown;
                    content?: unknown;
                    files?: unknown;
                  };
                  const role = msg.role;
                  if (
                    role !== "user" &&
                    role !== "assistant" &&
                    role !== "system"
                  ) {
                    continue;
                  }
                  const msgId =
                    typeof msg.id === "string" ? msg.id : randomUUID();
                  // Idempotent retry safety: skip if this deterministic input bubble already exists.
                  if (existingIds.has(msgId)) continue;
                  const parts: ChannelMessagePart[] = [];
                  if (Array.isArray(msg.files)) {
                    for (const rawFile of msg.files) {
                      if (!rawFile || typeof rawFile !== "object") continue;
                      const file = rawFile as {
                        type?: unknown;
                        mediaType?: unknown;
                        url?: unknown;
                        filename?: unknown;
                      };
                      if (
                        file.type === "file" &&
                        typeof file.url === "string" &&
                        typeof file.mediaType === "string"
                      ) {
                        parts.push({
                          type: "file",
                          mediaType: file.mediaType,
                          url: file.url,
                          ...(typeof file.filename === "string"
                            ? { filename: file.filename }
                            : {}),
                        });
                      }
                    }
                  }
                  const text =
                    typeof msg.content === "string" ? msg.content : "";
                  if (text.length > 0 || parts.length === 0) {
                    parts.push({
                      type: "text",
                      text,
                      state: "done",
                    });
                  }
                  await chatStore.appendMessage({
                    id: msgId,
                    threadId,
                    runId,
                    role: role as ChannelMessageRole,
                    parts,
                    ifNotExists: true,
                  });
                  existingIds.add(msgId);
                  appendedAny = true;
                }
              }
              if (appendedAny) {
                priorRecords = await chatStore.listMessages(threadId);
              }
              // Keep Bot B's prior conversation history, but exclude the newly persisted
              // `bot-handoff:<fromBotId>:<runId>` record so the current handoff prompt is not
              // double-injected alongside `handoff-delivery.ts`'s full attributed envelope.
              const historyForTurn = inputMsgId
                ? priorRecords.filter((msg) => msg.id !== inputMsgId)
                : priorRecords;

              const result = await runChannelTurn(
                ctx,
                {
                  runId,
                  workerId: chatWorkerId,
                  messages: historyForTurn,
                  abortController,
                  ...(isSpokenRelay && work
                    ? {
                        assistantMessageId: answerMessageId(
                          work.fromBotId,
                          runId,
                        ),
                      }
                    : {}),
                },
                {
                  store: chatStore,
                  streamBus: chatStreamBus,
                  resolveExecution: async ({ signal }) => ({
                    kind: "ag_ui_events" as const,
                    events: {
                      async *[Symbol.asyncIterator]() {
                        const stream = streamAgentEvents({
                          agent,
                          runInput,
                          signal,
                          onWaiting: () => {},
                          chunks: [],
                        });
                        for await (const event of stream) {
                          subscriber.next(event as unknown as BaseEvent);
                          yield event;
                        }
                      },
                    },
                  }),
                },
              );
              if (result.status === "failed") {
                subscriber.error(
                  new Error(result.error ?? "Handoff turn failed."),
                );
                return;
              }
              subscriber.complete();
            })().catch((error: unknown) => {
              subscriber.error(error);
            });

            return () => {
              if (!abortController.signal.aborted) {
                abortController.abort(
                  new Error("Handoff subscription closed."),
                );
              }
            };
          });
        },
        stop: async ({ threadId, runId }) => {
          chatStreamBus.cancel(threadId, runId, "Handoff stopped.");
          await chatStore.finishRunCas(runId, "stopped").catch(() => {});
          return true;
        },
      },
    }),
  });

  const sweep = async () => {
    try {
      const report = await runner.sweep();
      if (report.delivered.length > 0 || report.skipped.length > 0) {
        console.info(JSON.stringify({ type: "bot-handoff", ...report }));
      }
    } catch (error) {
      // A sweep that failed must not take the loop with it: the next one may find the database back.
      console.warn(
        "[handoff] a sweep could not run:",
        error instanceof Error ? error.message : error,
      );
    }
  };

  /*
   * ONE SWEEP AT A TIME ON THIS REPLICA, from both callers below. A sweep poked while one is
   * running is remembered rather than started, and runs once the current one ends — a wake-up
   * that arrived mid-sweep may be for a hop the running sweep's claim already missed.
   */
  let sweeping = false;
  let sweepAgain = false;
  const kick = async () => {
    if (sweeping) {
      sweepAgain = true;
      return;
    }
    sweeping = true;
    try {
      do {
        sweepAgain = false;
        await sweep();
      } while (sweepAgain);
    } finally {
      sweeping = false;
    }
  };

  /*
   * Woken by the queue itself, from any replica: a person is waiting through every hop, and the
   * poll below would spend up to two seconds per leg doing nothing. The poll stays as the
   * backstop — a notification is a latency optimisation, and one lost in transit costs one
   * interval, never the work. See repeatAfterEach for why an interval must not be used: an
   * interval would start another sweep every two seconds while a five-minute delivery runs, each
   * claiming a different batch, and this replica's concurrent agent runs would grow with the
   * backlog rather than stopping at the limit it was asked for.
   */
  const listener = await startWorkOfferedListener(
    config.databaseUrl,
    (kind) => {
      if (kind === HANDOFF_KIND) void kick();
    },
  );
  repeatAfterEach(kick, 2_000);
  return listener;
}
