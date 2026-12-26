import { buildResponsibilityTurn } from "@openbot/shared/responsibility-turn";
import type { ComponentCatalog } from "@openbot/toolkit/ports";
import { z } from "zod";
import { canUseComputer } from "../agents/computer-access";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import { serverTurnAdmission } from "../agents/turn-admission";
import {
  parseApprovalContinuation,
  parseApprovalResult,
} from "../approvals/types";
import type { AuditInitiator, AuditStore } from "../audit";
import {
  type ChannelActivityPort,
  createAutomationRunner,
} from "../automation/runner";
import {
  type ChatTurnRunnerOptions,
  createChatTurnRunner,
} from "../chat/headless-turn";
import type { ChatStore } from "../chat/store";
import type { StreamBus } from "../chat/stream-bus";
import type { ComputerGateway } from "../computer/gateway";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import type { Database } from "../db/client";
import type { DeliveryScope } from "../delivery/types";
import { markUntrusted } from "../untrusted-content";
import { createWorkQueue } from "../work/queue";
import {
  type BusyRetry,
  createResponsibilityEngine,
  type ResponsibilityEngine,
} from "./engine";
import { goalRunTools } from "./tools";
import { type ResponsibilityStore, whyItRepeats } from "./types";

/**
 * Wires the server responsibility engine onto `server/src/automation/runner.ts` and
 * `ChannelActivityPort`, posting replies to the watched conversation and delivery router.
 */
export function createServerResponsibilityEngine(deps: {
  database: Database;
  responsibilityStore: ResponsibilityStore;
  chatStore: ChatStore;
  chatStreamBus: StreamBus;
  chatWorkerId: string;
  componentCatalog: ComponentCatalog;
  buildAgentFor: ChatTurnRunnerOptions["buildAgentFor"];
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  computerGateway: ComputerGateway | undefined;
  agentProfileStore: AgentProfileStore;
  bootAuditStore: AuditStore;
  signInService: Parameters<typeof createHeadlessComputerTools>[0]["signIn"];
  channelStore: Pick<ChannelActivityPort, "recordActivity">;
  notify: (
    scope: DeliveryScope,
    input: { id: string; kind: "reply"; text: string },
  ) => Promise<void>;
  busyRetry?: BusyRetry;
}): ResponsibilityEngine {
  const {
    database,
    responsibilityStore,
    chatStore,
    chatStreamBus,
    chatWorkerId,
    componentCatalog,
    buildAgentFor,
    actorFor,
    computerGateway,
    agentProfileStore,
    bootAuditStore,
    signInService,
    channelStore,
  } = deps;
  const responsibilityQueue = createWorkQueue(database);
  const responsibilityEngine: ResponsibilityEngine = createResponsibilityEngine(
    {
      store: responsibilityStore,
      queue: responsibilityQueue,
      ...(deps.busyRetry ? { busyRetry: deps.busyRetry } : {}),
      runTurn: async (context) => {
        const initiator: AuditInitiator = {
          kind: "responsibility",
          id: context.responsibilityId,
        };
        const chatRunner = createChatTurnRunner({
          store: chatStore,
          streamBus: chatStreamBus,
          workerId: chatWorkerId,
          contextKind: "responsibility",
          channelIdFor: () => context.channelId,
          admission: serverTurnAdmission,
          components: componentCatalog,
          buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
          toolsForTurn: async () => {
            const tools = await goalRunTools({
              store: responsibilityStore,
              engine: responsibilityEngine,
              ownerUserId: context.ownerUserId,
              agentId: context.agentId,
              channelId: context.channelId,
              responsibilityRunId: context.runId,
            });
            const actor = await actorFor(context.ownerUserId);
            const computer =
              computerGateway &&
              canUseComputer(
                await agentProfileStore
                  .get(actor, context.agentId)
                  .catch(() => null),
                actor,
              )
                ? createHeadlessComputerTools({
                    gateway: computerGateway,
                    seat: await computerGateway.seatFor(
                      context.agentId,
                      actor.id,
                    ),
                    actor: { id: actor.id, userId: actor.id, initiator },
                    auditStore: bootAuditStore,
                    ...(signInService ? { signIn: signInService } : {}),
                  })
                : [];
            return [
              ...computer,
              ...tools.map((tool) => ({
                definition: {
                  name: tool.name,
                  description: tool.description,
                  parameters: z.toJSONSchema(tool.parameters),
                },
                execute: (args: unknown) => tool.execute(args),
              })),
            ];
          },
        });
        const automation = createAutomationRunner({
          runTurn: chatRunner,
          actorFor,
        });
        const saved = context.continuation;
        const snapshot = saved
          ? parseApprovalContinuation(saved.waiting.continuation)
          : undefined;
        const toolResult = saved
          ? parseApprovalResult(saved.response)
          : undefined;
        const outcome = await automation.executeTurn(
          {
            initiator: snapshot ? "approval_resume" : "trigger",
            ownerUserId: context.ownerUserId,
            botId: context.agentId,
            channelId: context.channelId,
            threadId: context.threadId,
            routineId: context.responsibilityId,
            auditInitiator: initiator,
            readOnly: false,
            skipPauseCheck: true,
            skipBusySignal: true,
            ...(snapshot && toolResult
              ? {
                  continuation: {
                    snapshot,
                    result: toolResult,
                    messageId: `responsibility-result:${context.runId}:${snapshot.toolCallId}`,
                  },
                }
              : {}),
            prompt: buildResponsibilityTurn({
              instruction: context.instruction,
              successCriteria: context.successCriteria,
              progress: context.progress,
              trigger: context.event,
              eventData: markUntrusted(
                JSON.stringify(context.event.payload),
                `${context.event.source} event`,
              ),
              responsibilityId: context.responsibilityId,
              ...(context.repeats
                ? { repeats: whyItRepeats(context.repeats) }
                : {}),
            }),
          },
          context.signal,
        );
        if (outcome.status === "succeeded") {
          return { replyText: outcome.replyText };
        }
        if (outcome.status === "waiting") throw outcome.suspension;
        if (outcome.status === "failed") throw outcome.error;
        throw new Error(outcome.reason);
      },
      onReply: async (context, text) => {
        await channelStore.recordActivity(
          await actorFor(context.ownerUserId),
          context.channelId,
          { text, agentId: context.agentId, at: new Date() },
          { id: `responsibility:${context.runId}` },
        );
        await deps.notify(
          {
            ownerUserId: context.ownerUserId,
            channelId: context.channelId,
            agentId: context.agentId,
            threadId: context.threadId,
          },
          { id: `responsibility:${context.runId}`, kind: "reply", text },
        );
      },
    },
  );
  return responsibilityEngine;
}
