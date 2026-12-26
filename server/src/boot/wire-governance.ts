import { completeSimple } from "@mariozechner/pi-ai";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
} from "@openbot/shared/action-card";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq, inArray } from "drizzle-orm";
import {
  createActionCardEmitters,
  createActionCardEventHub,
  createActionCardStore,
  createChannelPresenceTracker,
} from "../action-cards";
import { resolveModelForRun } from "../agent-builder";
import { canUseComputer } from "../agents/computer-access";
import { runsIsolated } from "../agents/isolation";
import { ApprovalRefusedError } from "../approvals/types";
import { createServerApprovalService } from "../approvals/wiring";
import type { AuditInitiator } from "../audit";
import { startRetentionSweeps } from "../audit-retention";
import {
  buildGoalJudgePrompt,
  createBotGoalController,
  createBotGoalsStore,
  createBotTodosStore,
  parseGoalJudgeVerdict,
} from "../bot-dock";
import { personBrowserId, personBrowserInstallId } from "../browser/person";
import {
  botOwnership,
  createComputerSeatResolver,
} from "../computer/computer-key";
import { createComputerGateway } from "../computer/gateway";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import { createSnapshotStore } from "../computer/snapshot-store";
import type { DeploymentConfig } from "../config";
import { agents, recorderConnections, users } from "../db/schema";
import { createDeliveryStore } from "../delivery/store";
import {
  buildActionCardPushPayload,
  buildTurnPushPayload,
  createWebPushService,
  createWebPushStore,
  DEFAULT_PUSH_COOLDOWN_SECONDS,
  readWebPushConfig,
} from "../delivery/web-push";
import type { SignInService } from "../passwords/service";
import { createProactiveStore } from "../proactive/store";
import {
  omitDisabledThinking,
  resolvePiProviderAuth,
} from "../runtime/provider-auth";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";

export function wireGovernanceServices(
  config: DeploymentConfig,
  core: CoreServices,
  bindings: BootBindings,
) {
  const {
    database,
    agentProfileStore,
    computerProvider,
    policyStore,
    bootAuditStore,
    pageFrameStore,
    actorFor,
    sourceForCoordinationRun,
    authoriseQuestion,
    storedApprovals,
    runtimeModel,
    reviewActions,
  } = core;

  const actionCardStore = createActionCardStore(database);
  const actionCardEvents = createActionCardEventHub();
  const channelPresence = createChannelPresenceTracker();
  const deliveryStore = createDeliveryStore(database);
  const avatarSigningSecret = config.auth?.secret ?? config.keyEncryptionKey;
  const webPushService = createWebPushService({
    config: readWebPushConfig(process.env),
    store: createWebPushStore(database),
    avatarSecret: avatarSigningSecret,
  });

  const notifyPushForActionCard = (card: ActionCard, ownerUserId: string) => {
    if (!webPushService.enabled) return;
    void (async () => {
      const [botRow] = await database
        .select({ name: agents.name })
        .from(agents)
        .where(eq(agents.id, card.botId))
        .limit(1);
      const payload = buildActionCardPushPayload({
        cardId: card.id,
        botId: card.botId,
        botName: botRow?.name ?? "Supabots",
        headline: card.headline,
        summary: card.summary,
        secret: avatarSigningSecret,
      });
      if (card.status === "needs_you" || card.status === "failed") {
        await webPushService.notifyUser(ownerUserId, payload);
        return;
      }
      const cooldownSeconds = await webPushService
        .getCooldownSeconds(ownerUserId)
        .catch(() => DEFAULT_PUSH_COOLDOWN_SECONDS);
      await webPushService.notifyUser(ownerUserId, payload, {
        cooldownKey: `card:${card.botId}`,
        cooldownMs: cooldownSeconds * 1000,
      });
    })().catch(() => {});
  };

  const actionCardEmitters = createActionCardEmitters({
    store: actionCardStore,
    events: actionCardEvents,
    presence: channelPresence,
    notifyPush: notifyPushForActionCard,
  });

  const notifyPushForTurn = ({
    ctx,
    runId,
    status,
    parts,
    assistantText,
    error,
  }: {
    ctx: Parameters<typeof buildTurnPushPayload>[0]["ctx"];
    runId: string;
    status: Parameters<typeof buildTurnPushPayload>[0]["status"];
    parts?: ReadonlyArray<{ type: string; toolName?: string }>;
    assistantText: string;
    error: string | null;
  }) => {
    if (status === "failed" && ctx.actorUserId) {
      actionCardEmitters.emitFailedRun({
        ownerUserId: ctx.actorUserId,
        botId: ctx.agentId,
        channelId: ctx.channelId ?? null,
        runId,
        rawError: error ?? "Unknown error",
      });
    }
    const proposedCardInTurn = (parts ?? []).some(
      (part) =>
        part.type === "dynamic-tool" && part.toolName === "propose_action_card",
    );
    if (!webPushService.enabled || !ctx.actorUserId || proposedCardInTurn)
      return;
    if (
      status === "completed" &&
      channelPresence.isUserViewingChannel(ctx.actorUserId, ctx.channelId)
    ) {
      return;
    }
    const userId = ctx.actorUserId;
    void (async () => {
      const [botRow] = await database
        .select({ name: agents.name })
        .from(agents)
        .where(eq(agents.id, ctx.agentId))
        .limit(1);
      const payload = buildTurnPushPayload({
        ctx,
        status,
        botName: botRow?.name ?? "Supabots",
        assistantText,
        secret: avatarSigningSecret,
      });
      if (!payload) return;
      if (status === "waiting_input") {
        await webPushService.notifyUser(userId, payload);
        return;
      }
      const cooldownSeconds = await webPushService
        .getCooldownSeconds(userId)
        .catch(() => DEFAULT_PUSH_COOLDOWN_SECONDS);
      await webPushService.notifyUser(userId, payload, {
        cooldownKey: ctx.agentId,
        cooldownMs: cooldownSeconds * 1000,
      });
    })().catch(() => {});
  };

  const botTodosStore = createBotTodosStore(database);
  const botGoalsStore = createBotGoalsStore(database);
  const botGoalController = createBotGoalController({
    goalsStore: botGoalsStore,
    judge: async ({ userId, botId, goal, assistantText }) => {
      const prompt = buildGoalJudgePrompt(goal, assistantText);
      try {
        const threadId = bindings.resolveGoalJudgeThreadId(userId, botId);
        const picked = threadId
          ? await bindings
              .pickModelForRun(userId, threadId, { unattended: false })
              .catch(() => null)
          : null;
        const effectiveModel = picked
          ? resolveModelForRun(runtimeModel, picked)
          : runtimeModel;
        const providerKey = await bindings
          .resolveProviderApiKey(effectiveModel.provider)
          .catch(() => null);
        const resolved = await resolvePiProviderAuth({
          provider: effectiveModel.provider,
          model: effectiveModel.defaultModel,
          apiKey: providerKey,
          resolveWebOAuthToken: (provider) =>
            bindings.resolveWebOAuthToken(provider),
        });
        const message = await completeSimple(
          resolved.model,
          {
            messages: [
              { role: "user", content: prompt, timestamp: Date.now() },
            ],
          },
          {
            apiKey: resolved.apiKey,
            maxTokens: 512,
            signal: AbortSignal.timeout(20_000),
            onPayload: omitDisabledThinking,
          },
        );
        if (
          message.stopReason !== "error" &&
          message.stopReason !== "aborted"
        ) {
          const text = message.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("");
          if (text.trim()) return parseGoalJudgeVerdict(text);
        }
      } catch {
        // Fall back to deployment-level reviewActions when per-user/OAuth provider auth is unavailable.
      }
      return parseGoalJudgeVerdict(await reviewActions(prompt));
    },
    onGoalUpdated: (userId, botId, goal) =>
      bindings.publishGoalUpdated(userId, botId, goal),
    onGoalEscalate: (event) => {
      if (channelPresence.isUserViewingChannel(event.userId, event.channelId))
        return;
      const safeTitle = redactSecrets(event.goal.title);
      const safeReason = redactSecrets(event.reason);
      void actionCardStore
        .upsertCard({
          ownerUserId: event.userId,
          botId: event.botId,
          channelId: event.channelId,
          sourceKind: "routine",
          sourceRef: `goal:${event.goal.id}:${event.verdict}`,
          topic: "Goal",
          status: event.verdict === "done" ? "ready" : "needs_you",
          stopReason: event.verdict === "done" ? "review" : "blocked",
          kind: "steps",
          headline:
            event.verdict === "done"
              ? `Goal complete: ${safeTitle}`.slice(
                  0,
                  ACTION_CARD_LIMITS.headlineMax,
                )
              : `Goal paused: ${safeTitle}`.slice(
                  0,
                  ACTION_CARD_LIMITS.headlineMax,
                ),
          summary: safeReason.slice(0, ACTION_CARD_LIMITS.summaryMax),
          rows: [],
          ctaLabel: event.verdict === "done" ? "Mark reviewed" : "Open chat",
        })
        .then(({ card, created }) => {
          actionCardEvents.publish(event.userId, {
            type: created ? "card.created" : "card.updated",
            card,
          });
          notifyPushForActionCard(card, event.userId);
        })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              type: "action-card-goal-escalate-failed",
              goalId: event.goal.id,
              error: sanitizeRunError(
                error instanceof Error ? error.message : String(error),
              ),
            }),
          );
        });
    },
  });

  const computerSeats = computerProvider
    ? createComputerSeatResolver({
        runsIsolated: (botId) => runsIsolated(database, botId),
        bot: botOwnership(database),
        canIsolate: computerProvider.isolation === "per-person",
      })
    : undefined;

  let signInServiceRef: SignInService | undefined;
  let computerGateway: ReturnType<typeof createComputerGateway> | undefined;

  const approvalComputerTools = async (
    ownerUserId: string,
    agentId: string,
    initiator: AuditInitiator,
  ) => {
    const actor = await actorFor(ownerUserId);
    const profile = await agentProfileStore.get(actor, agentId);
    if (!profile)
      throw new ApprovalRefusedError("That Bot is no longer available to you.");
    return computerGateway && canUseComputer(profile, actor)
      ? createHeadlessComputerTools({
          gateway: computerGateway,
          seat: await computerGateway.seatFor(agentId, actor.id),
          actor: { id: actor.id, userId: actor.id, initiator },
          auditStore: bootAuditStore,
          ...(signInServiceRef ? { signIn: signInServiceRef } : {}),
        })
      : [];
  };

  const approvalService = createServerApprovalService({
    storedApprovals,
    config,
    sourceForCoordinationRun,
    agentProfileStore,
    actorFor,
    database,
    authoriseQuestion,
    readThreadMessages: (params) => bindings.readChatThreadMessages(params),
    approvalComputerTools,
    review: (prompt, signal) => reviewActions(prompt, signal),
    notify: (scope, input) => bindings.deliveryNotifications(scope, input),
    onApprovalPending: (event) => actionCardEmitters.emitApprovalPending(event),
    onApprovalSettled: (event) => bindings.syncActionCardApprovalSettled(event),
  });

  const proactiveStore = createProactiveStore(database);
  const retentionSweeps = startRetentionSweeps(
    config.databaseUrl,
    config.auditRetentionDays,
    pageFrameStore,
    { proactive: proactiveStore },
  );

  computerGateway = computerProvider
    ? createComputerGateway({
        provider: computerProvider,
        ...(computerSeats ? { seats: computerSeats } : {}),
        people: async (ids) =>
          new Map(
            (
              await database
                .select({ id: users.id, name: users.name, email: users.email })
                .from(users)
                .where(inArray(users.id, ids))
            ).map((row) => [row.id, { name: row.name, email: row.email }]),
          ),
        browserOwners: async (computerIds) => {
          const rows = await database
            .selectDistinct({ userId: recorderConnections.userId })
            .from(recorderConnections)
            .where(
              and(
                eq(recorderConnections.via, "openbot-browser"),
                inArray(
                  recorderConnections.installId,
                  computerIds.map(personBrowserInstallId),
                ),
              ),
            );
          const wanted = new Set(computerIds);
          return new Map(
            rows
              .map((row) => [personBrowserId(row.userId), row.userId] as const)
              .filter(([computerId]) => wanted.has(computerId)),
          );
        },
        auditStore: bootAuditStore,
        approvalGate: approvalService.gate,
        policy: () => policyStore.get(),
        snapshots: createSnapshotStore(database),
        pageFrames: pageFrameStore,
        allowPrivateHosts: config.computer?.allowPrivateHosts,
        token: config.computer?.token,
        onHelpRequested: (event) => {
          if (event.source === "manual") return;
          actionCardEmitters.emitBrowserControlRequested({
            ownerUserId: event.ownerUserId,
            botId: event.botId,
            channelId: event.channelId,
            requestId: event.requestId,
            mode: event.mode,
            reason: event.reason,
            ...(event.url ? { url: event.url } : {}),
            ...(event.site ? { site: event.site } : {}),
          });
        },
        onSecretRequested: (event) => {
          actionCardEmitters.emitBrowserControlRequested({
            ownerUserId: event.ownerUserId,
            botId: event.botId,
            channelId: event.channelId,
            requestId: event.requestId,
            mode: "secret",
            reason: event.reason,
            fieldLabel: event.fieldLabel,
            ...(event.url ? { url: event.url } : {}),
            ...(event.site ? { site: event.site } : {}),
          });
        },
        onControlSettled: (event) => {
          actionCardEmitters.syncBrowserControlSettled({
            ownerUserId: event.ownerUserId,
            requestId: event.requestId,
            outcome: event.outcome,
          });
        },
      })
    : undefined;

  return {
    actionCardStore,
    actionCardEvents,
    channelPresence,
    deliveryStore,
    webPushService,
    notifyPushForActionCard,
    actionCardEmitters,
    notifyPushForTurn,
    botTodosStore,
    botGoalsStore,
    botGoalController,
    approvalComputerTools,
    approvalService,
    proactiveStore,
    retentionSweeps,
    computerGateway,
    setSignInService: (service: SignInService | undefined) => {
      signInServiceRef = service;
    },
  };
}

export type GovernanceServices = ReturnType<typeof wireGovernanceServices>;
