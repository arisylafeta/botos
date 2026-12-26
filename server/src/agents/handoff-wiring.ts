import { randomUUID } from "node:crypto";
import {
  answerMessageId,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import { workOwner } from "@openbot/shared/work-owner";
import { eq, inArray } from "drizzle-orm";
import {
  type AuditInitiator,
  type AuditStore,
  handoffInitiator,
} from "../audit";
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
import {
  type AgUiAgent,
  type AgUiBaseEvent,
  type AgUiRunInput,
  createAgUiEventStream,
} from "../runtime/pi-agent";
import { repeatAfterEach } from "../work/loop";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "../work/queue";
import { HANDOFF_KIND } from "./handoff";
import { createHandoffDelivery } from "./handoff-delivery";
import { createHandoffRunner } from "./handoff-runner";
import { signHandoffDeliveryRun } from "./handoff-signing";
import type { HandoffWork } from "./handoff-types";
import type { AgentActor } from "./profile-types";
import { serverTurnAdmission } from "./turn-admission";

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
    return (direct ?? group)?.deletedAt
      ? "the conversation it was going to was deleted"
      : null;
  };
}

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
      ).map((r) => [r.id, r.name]),
    );
}

function toBaseEvent(ev: Record<string, unknown>): AgUiBaseEvent {
  return ev as AgUiBaseEvent;
}

export async function startHandoffDelivery(deps: {
  config: DeploymentConfig;
  database: Database;
  bootAuditStore: AuditStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  copilotRuntime: {
    agentFor: (input: {
      actor: AgentActor;
      botId: string;
      initiator?: AuditInitiator;
      depth?: number;
    }) => Promise<AgUiAgent>;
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
  const workByRunId = new Map<string, HandoffWork>();
  const runner = createHandoffRunner({
    queue: createWorkQueue(database),
    owner: workOwner("handoff"),
    auditStore: bootAuditStore,
    sign: (work, claim) =>
      signHandoffDeliveryRun(work, config.keyEncryptionKey, undefined, claim),
    onSettled: (work) => channelStore.signalWork(work.threadId),
    answerGone: answerGoneFrom(database),
    delivery: createHandoffDelivery({
      prepareRunInput: async (input, work) => {
        workByRunId.set(input.runId, work);
        return input;
      },
      admission: serverTurnAdmission,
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
          if (!(await chatStore.heartbeatRun(runId, chatWorkerId))) {
            const err = Object.assign(
              new Error("Handoff run lock is no longer held."),
              {
                name: "PlatformRequestError",
                status: 409,
              },
            );
            throw err;
          }
        },
        release: async ({ runId }) => {
          await chatStore
            .finishRunCas(runId, "failed", "Released before run finished.")
            .catch(() => {});
        },
      },
      mintThreadId: () => threadIdentity.mint(),
      resolveTargetThread: async (work) => {
        const channel = await channelStore.direct(
          await actorFor(work.actorId),
          work.toBotId,
        );
        return { threadId: channel.threadId, channelId: channel.id };
      },
      prepareInputAttachments: async ({
        work,
        targetThreadId,
        targetChannelId,
        inputMessageId,
      }) => {
        const existing = (await chatStore.listMessages(targetThreadId)).find(
          (m) => m.id === inputMessageId,
        );
        if (existing) {
          return existing.parts
            .filter((p): p is ChannelMessageFilePart => p.type === "file")
            .map((p) => {
              const id = p.url.replace(/^\/api\/attachments\//, "");
              return {
                id,
                sourceId: id,
                name: p.filename ?? "Attachment",
                mimeType: p.mediaType,
                sizeBytes: 0,
                url: p.url,
              };
            });
        }
        return cloneAttachmentsToChannel(
          database,
          {
            actorId: work.actorId,
            sourceThreadId: work.threadId,
            targetChannelId,
          },
          work.attachments ?? [],
        );
      },
      announce: async (input) => {
        const [mapped] = await database
          .select({ channelId: intelligenceChannelMappings.channelId })
          .from(intelligenceChannelMappings)
          .where(eq(intelligenceChannelMappings.threadId, input.threadId))
          .limit(1);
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
      setBusy: (input) => channelStore.signalBusy(input.threadId, input.busy),
      botNames: botNamesFrom(database),
      newRunId: () => randomUUID(),
      runner: {
        run: ({ threadId, agent, input, persistedInputMessages }) => {
          const runInput = input as AgUiRunInput;
          const runId = runInput.runId;
          const work = workByRunId.get(runId);
          workByRunId.delete(runId);
          const rawInit = handoffInitiator(
            work?.fromBotId ?? "unknown",
            work?.initiator,
          );
          const initiator: Extract<
            RunContext,
            { kind: "handoff" }
          >["initiator"] =
            rawInit.kind === "handoff"
              ? rawInit
              : {
                  kind: "handoff",
                  id: work?.fromBotId ?? "unknown",
                  origin: rawInit,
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

          return createAgUiEventStream((subscriber) => {
            const ac = new AbortController();
            void (async () => {
              const inputMsgId =
                work && !work.answerIn
                  ? handoffInputMessageId(work.fromBotId, work.runId)
                  : undefined;
              const isSpoken = Boolean(
                work?.answerIn &&
                  typeof work.answer === "string" &&
                  work.answer.trim(),
              );
              let prior = await chatStore.listMessages(threadId);
              const seenIds = new Set(prior.map((m) => m.id));
              let appended = false;
              for (const raw of persistedInputMessages ?? []) {
                if (!raw || typeof raw !== "object") continue;
                const msg = raw as {
                  id?: unknown;
                  role?: unknown;
                  content?: unknown;
                  files?: unknown;
                };
                if (
                  msg.role !== "user" &&
                  msg.role !== "assistant" &&
                  msg.role !== "system"
                )
                  continue;
                const msgId =
                  typeof msg.id === "string" ? msg.id : randomUUID();
                if (seenIds.has(msgId)) continue;
                const parts: ChannelMessagePart[] = [];
                if (Array.isArray(msg.files)) {
                  for (const rf of msg.files) {
                    if (!rf || typeof rf !== "object") continue;
                    const f = rf as {
                      type?: unknown;
                      mediaType?: unknown;
                      url?: unknown;
                      filename?: unknown;
                    };
                    if (
                      f.type === "file" &&
                      typeof f.url === "string" &&
                      typeof f.mediaType === "string"
                    ) {
                      parts.push({
                        type: "file",
                        mediaType: f.mediaType,
                        url: f.url,
                        ...(typeof f.filename === "string"
                          ? { filename: f.filename }
                          : {}),
                      });
                    }
                  }
                }
                const text = typeof msg.content === "string" ? msg.content : "";
                if (text.length > 0 || parts.length === 0) {
                  parts.push({ type: "text", text, state: "done" });
                }
                await chatStore.appendMessage({
                  id: msgId,
                  threadId,
                  runId,
                  role: msg.role as ChannelMessageRole,
                  parts,
                  ifNotExists: true,
                });
                seenIds.add(msgId);
                appended = true;
              }
              if (appended) prior = await chatStore.listMessages(threadId);
              const historyForTurn = inputMsgId
                ? prior.filter((m) => m.id !== inputMsgId)
                : prior;
              const result = await runChannelTurn(
                ctx,
                {
                  runId,
                  workerId: chatWorkerId,
                  messages: historyForTurn,
                  abortController: ac,
                  ...(isSpoken && work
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
                          subscriber.next?.(toBaseEvent(event));
                          yield event;
                        }
                      },
                    },
                  }),
                },
              );
              if (result.status === "failed") {
                subscriber.error?.(
                  new Error(result.error ?? "Handoff turn failed."),
                );
                return;
              }
              subscriber.complete?.();
            })().catch((err: unknown) => subscriber.error?.(err));
            return () => {
              if (!ac.signal.aborted)
                ac.abort(new Error("Handoff subscription closed."));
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
        try {
          const report = await runner.sweep();
          if (report.delivered.length > 0 || report.skipped.length > 0) {
            console.info(JSON.stringify({ type: "bot-handoff", ...report }));
          }
        } catch (err) {
          console.warn(
            "[handoff] a sweep could not run:",
            err instanceof Error ? err.message : err,
          );
        }
      } while (sweepAgain);
    } finally {
      sweeping = false;
    }
  };
  const listener = await startWorkOfferedListener(
    config.databaseUrl,
    (kind) => {
      if (kind === HANDOFF_KIND) void kick();
    },
  );
  repeatAfterEach(kick, 2_000);
  return listener;
}
