import { workOwner } from "@openbot/shared/work-owner";
import { createHandoffRunner } from "../agents/handoff-runner";
import { createPersonResponseTick } from "../approvals/person-response-sweep";
import { waitForReplyInTranscript } from "../approvals/reply-in-transcript";
import { createApprovalResumeTick } from "../approvals/resume-sweep";
import {
  forgetSettledSummaries,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
} from "../channels/summary";
import { createChannelTitler } from "../channels/titler";
import { toAgUiMessages } from "../chat/pause-tools";
import type { DeploymentConfig } from "../config";
import { DELIVERY_WORK_KINDS } from "../delivery/router";
import { startInProcessRoutineSweep } from "../routines/in-process-sweep";
import { repeatAfterEach } from "../work/loop";
import { createWorkQueue } from "../work/queue";
import type { SweepDescriptor } from "./module";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { DomainEngineServices } from "./wire-engines";
import type { GovernanceServices } from "./wire-governance";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";
import type { WorkerServices } from "./wire-workers";

function safeSweep(label: string, fn: () => Promise<unknown>) {
  return async () => {
    try {
      await fn();
    } catch (error) {
      console.warn(
        `[${label}] sweep failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  };
}

export function buildRuntimeSweeps(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  mm: ModelMemoryServices,
  rt: TurnRuntimeServices,
  engines: DomainEngineServices,
  workers: WorkerServices,
  bindings: BootBindings,
): SweepDescriptor[] {
  const {
    database,
    channelStore,
    bootAuditStore,
    actorFor,
    sourceForCoordinationRun,
    authoriseQuestion,
    runtimeModel,
  } = core;
  const { approvalService } = gov;
  const { routineStore, responsibilityStore } = plugins;
  const { resolveRuntimeModelApiKey, recorderExtension, memoryRuntime } = mm;
  const { chatStore, routineRunner } = rt;
  const {
    responsibilityEngine,
    responsibilityAnswerTurn,
    approvalQueue,
    executeApprovedAction,
    approvalContinuationRunner,
    groupConversations,
  } = engines;
  const {
    deliveryRouter,
    taskRunner,
    proactiveEngine,
    wakeUpRunner,
    backgroundAgentRunners,
  } = workers;

  const reaper = createHandoffRunner({
    queue: createWorkQueue(database),
    owner: workOwner("reaper"),
    sign: () => "",
    auditStore: bootAuditStore,
    delivery: {
      deliver: async () => {
        throw new Error("the reaper does not deliver hops");
      },
    },
  });

  const channelSummaries = {
    database,
    queue: createWorkQueue(database),
    transcript: {
      getThreadMessages: (params: { threadId: string; userId: string }) =>
        bindings.readChatThreadMessages(params),
    },
    title: createChannelTitler({
      provider: runtimeModel.provider,
      model: runtimeModel.defaultModel,
      ...(runtimeModel.plan ? { plan: runtimeModel.plan } : {}),
      resolveApiKey: resolveRuntimeModelApiKey,
    }),
    owner: workOwner("summariser"),
  };

  return [
    {
      name: "recorder-expiry",
      start: () =>
        repeatAfterEach(
          safeSweep("recorder-expiry", () =>
            recorderExtension.connections.expire(),
          ),
          60_000,
        ),
    },
    {
      name: "memory",
      start: () => repeatAfterEach(memoryRuntime.sweep, 60_000),
    },
    {
      name: "routine",
      start: () =>
        startInProcessRoutineSweep({
          routineStore,
          queue: createWorkQueue(database),
          dispatch: async (routineRunId) => {
            void routineRunner.run(routineRunId).catch(() => {});
          },
          owner: workOwner("routines"),
        }),
    },
    {
      name: "responsibility",
      start: () =>
        repeatAfterEach(async () => {
          try {
            const report = await responsibilityEngine.dispatch({
              owner: workOwner("responsibility"),
              limit: 1,
            });
            if (
              report.succeeded.length ||
              report.failed.length ||
              report.waiting.length ||
              report.busy.length
            ) {
              console.info(
                JSON.stringify({ type: "responsibility-dispatch", ...report }),
              );
            }
          } catch (error) {
            console.error(
              JSON.stringify({
                type: "responsibility-dispatch-error",
                error: error instanceof Error ? error.message : String(error),
                timestamp: new Date().toISOString(),
              }),
            );
          }
        }, 2_000),
    },
    {
      name: "approval-resume",
      start: () =>
        repeatAfterEach(
          createApprovalResumeTick({
            approvalQueue,
            approvalOwner: workOwner("approval"),
            approvalService,
            executeApprovedAction,
            database,
            responsibilityStore,
            groupConversations,
            approvalContinuationRunner,
            channelStore,
            actorFor,
            notify: (scope, input) =>
              bindings.deliveryNotifications(scope, input),
            transcriptHolds: waitForReplyInTranscript({
              read: async ({ threadId }) =>
                toAgUiMessages(await chatStore.listMessages(threadId)),
            }),
          }),
          2_000,
        ),
    },
    {
      name: "task",
      start: () =>
        repeatAfterEach(
          safeSweep("task-sweep", () => taskRunner.sweep()),
          60_000,
        ),
    },
    {
      name: "proactive",
      start: () =>
        repeatAfterEach(
          safeSweep("proactive-sweep", () => proactiveEngine.sweep()),
          60_000,
        ),
    },
    {
      name: "wake-up",
      start: () =>
        repeatAfterEach(async () => {
          try {
            const report = await wakeUpRunner.sweep();
            if (report.ran.length || report.skipped.length) {
              console.info(
                JSON.stringify({ type: "bot-follow-up", ...report }),
              );
            }
          } catch (error) {
            console.error(
              JSON.stringify({
                type: "bot-follow-up-error",
                error: error instanceof Error ? error.message : String(error),
                timestamp: new Date().toISOString(),
              }),
            );
          }
        }, 5_000),
    },
    {
      name: "wake-up-reaper",
      start: () =>
        repeatAfterEach(async () => {
          await wakeUpRunner.reap().catch(() => 0);
        }, 60 * 60_000),
    },
    ...DELIVERY_WORK_KINDS.map(
      (kind): SweepDescriptor => ({
        name: `delivery:${kind}`,
        start: () =>
          repeatAfterEach(
            safeSweep(`delivery:${kind}`, () => deliveryRouter.sweep(kind)),
            2_000,
          ),
      }),
    ),
    {
      name: "group",
      start: () =>
        repeatAfterEach(
          safeSweep("group-sweep", async () => {
            while (await groupConversations.sweep()) {}
          }),
          1_000,
        ),
    },
    {
      name: "person-response",
      start: () =>
        repeatAfterEach(
          createPersonResponseTick({
            approvalQueue,
            personResponseOwner: workOwner("person-response"),
            authoriseQuestion,
            approvalContinuationRunner,
            responsibilityStore,
            responsibilityAnswerTurn,
            sourceForCoordinationRun,
            channelStore,
            actorFor,
            notify: (scope, input) =>
              bindings.deliveryNotifications(scope, input),
          }),
          2_000,
        ),
    },
    {
      name: "handoff-reaper",
      start: () =>
        repeatAfterEach(async () => {
          try {
            const purged = await reaper.reap();
            if (purged > 0) {
              console.info(
                JSON.stringify({ type: "bot-handoff-reaped", purged }),
              );
            }
          } catch (error) {
            console.warn(
              "[handoff] hops that are over could not be dropped:",
              error instanceof Error ? error.message : error,
            );
          }
        }, 60 * 60_000),
    },
    {
      name: "channel-summaries",
      start: () =>
        repeatAfterEach(async () => {
          try {
            await offerChannelsAwaitingSummary(channelSummaries);
            const report = await summariseClaimedChannels(channelSummaries);
            if (report.written.length > 0) {
              console.info(
                JSON.stringify({
                  type: "channel-summaries",
                  written: report.written,
                }),
              );
            }
            await forgetSettledSummaries(channelSummaries);
          } catch (error) {
            console.warn(
              "[channels] conversations could not be named:",
              error instanceof Error ? error.message : error,
            );
          }
        }, 10_000),
    },
    ...(config.backgroundAgentsEnabled
      ? ([
          {
            name: "bg-control",
            start: () =>
              repeatAfterEach(
                safeSweep("bg-agents:control", () =>
                  backgroundAgentRunners.sweepControl(),
                ),
                1_000,
              ),
          },
          {
            name: "bg-callback",
            start: () =>
              repeatAfterEach(
                safeSweep("bg-agents:callback", () =>
                  backgroundAgentRunners.sweepCallbacks(),
                ),
                1_500,
              ),
          },
          {
            name: "bg-dispatch",
            start: () =>
              repeatAfterEach(
                safeSweep("bg-agents:dispatch", () =>
                  backgroundAgentRunners.sweepDispatch(),
                ),
                1_500,
              ),
          },
          {
            name: "bg-watch",
            start: () =>
              repeatAfterEach(
                safeSweep("bg-agents:watch", () =>
                  backgroundAgentRunners.sweepWatch(),
                ),
                2_000,
              ),
          },
          {
            name: "bg-reap",
            start: () =>
              repeatAfterEach(
                safeSweep("bg-agents:reap", () =>
                  backgroundAgentRunners.sweepReap(),
                ),
                30_000,
              ),
          },
        ] satisfies SweepDescriptor[])
      : []),
  ];
}
