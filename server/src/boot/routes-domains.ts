import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import { type Env, Hono, type MiddlewareHandler, type Schema } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createActionCardRoutes } from "../action-cards/routes";
import { computerAccessCheck } from "../agents/computer-access";
import { deploymentCanIsolate } from "../agents/isolation";
import type { BotAccessCheck } from "../agents/profile-policy";
import { createAgentRoutes } from "../agents/routes";
import { createArtifactRoutes } from "../artifacts";
import type { AppVariables } from "../auth/guards";
import { createBotBrowser } from "../browser/bot-browser";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
} from "../channels/attachments";
import { createChannelRoutes } from "../channels/routes";
import { createChatRoutes } from "../chat/routes";
import { createPolicyTranslateRoutes } from "../computer/policy-translate";
import { createComputerRoutes } from "../computer/routes";
import { createTranscriptionProvider } from "../dictation/provider";
import { createDictationRoutes } from "../dictation/routes";
import { createHostAccessRoutes } from "../host-access/routes";
import { createMediaSettingsRoutes } from "../media/routes";
import { createProviderKeyRoutes } from "../provider-keys";
import { createWebProviderOAuthRoutes } from "../provider-oauth-web";
import { createRoutineRoutes } from "../routines/routes";
import { createRoutingRoutes } from "../routing/routes";
import { createCoworkerRoutingService } from "../routing/service";
import {
  defineRouteModule,
  type RouteModule,
  type RouteModuleSpec,
} from "../transport/factory";
import { createVoiceProvider } from "../voice/provider";
import { createVoiceRoutes } from "../voice/routes";
import type { LegacyAppServices } from "./compat-types";
import type { ServerModule } from "./module";

const MULTIPART_FRAMING_ALLOWANCE = 64 * 1024;
export const UPLOAD_BODY_LIMIT_BYTES =
  MAX_IMAGE_BYTES + MULTIPART_FRAMING_ALLOWANCE;

export function createPrimaryDomainModule(
  deps: LegacyAppServices,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  canUseBot: BotAccessCheck,
): ServerModule {
  const {
    config,
    auditReader,
    auditStore,
    credentialService,
    computerGateway,
    computerPolicy,
    agentProfileStore,
    channelStore,
    channelEvents,
    pluginStore,
    intentRouter,
    pageFrames,
    routineRunner,
    routineStore,
    attachmentDatabase,
    hostAccessBroker,
    desktopHostToken,
    userPreferences,
    voiceSessions,
    coworker,
  } = deps;

  const routes: RouteModule[] = [];
  const push = <E extends Env, S extends Schema, P extends string>(
    route: RouteModuleSpec<E, S, P>,
  ) => {
    routes.push(defineRouteModule(route));
  };

  push({
    name: "dictation",
    basePath: "/api/audio",
    trustTier: "authenticated",
    selfGuarded: true,
    router: createDictationRoutes(
      requireUser,
      config.transcription
        ? createTranscriptionProvider(config.transcription)
        : undefined,
    ),
  });
  push({
    name: "voice",
    basePath: "/api/voice",
    trustTier: "authenticated",
    selfGuarded: true,
    router: createVoiceRoutes(
      requireUser,
      config.voice ? createVoiceProvider(config.voice) : undefined,
      channelStore,
      agentProfileStore,
      voiceSessions,
      undefined,
      config.voice?.provider === "openai-live" && coworker?.liveVoice
        ? {
            config: config.voice,
            createBrainRunner: coworker.liveVoice.createBrainRunner,
            ...(coworker.liveVoice.loadRecentChat
              ? { loadRecentChat: coworker.liveVoice.loadRecentChat }
              : {}),
            ...(coworker.liveVoice.brainModel
              ? { brainModel: coworker.liveVoice.brainModel }
              : {}),
          }
        : undefined,
    ),
  });

  if (coworker?.chat) {
    push({
      name: "chat",
      basePath: "/api/chat",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createChatRoutes({
        ...coworker.chat,
        ...(coworker.models ? { modelCatalogue: coworker.models } : {}),
        requireUser,
      }),
    });
  }
  if (coworker?.artifacts) {
    push({
      name: "artifacts",
      basePath: "/api/artifacts",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createArtifactRoutes({
        requireUser,
        store: coworker.artifacts.store,
        events: coworker.artifacts.events,
        frameSigningSecret: config.auth?.secret ?? config.keyEncryptionKey,
      }),
    });
  }
  if (coworker?.actionCards) {
    push({
      name: "action-cards",
      basePath: "/api/action-cards",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createActionCardRoutes({ ...coworker.actionCards, requireUser }),
    });
  }
  if (coworker?.mediaSettings) {
    push({
      name: "media-settings",
      basePath: "/",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createMediaSettingsRoutes({
        requireUser,
        store: coworker.mediaSettings,
        credentialService,
        auditStore,
        ...(coworker.models
          ? {
              onProviderKeyChanged: () => {
                void coworker.models?.invalidate();
              },
            }
          : {}),
      }),
    });
  }
  if (credentialService || coworker?.mediaSettings) {
    push({
      name: "provider-keys",
      basePath: "/",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createProviderKeyRoutes({
        requireUser,
        credentialService,
        ...(coworker?.models
          ? {
              onProviderKeyChanged: () => {
                void coworker.models?.invalidate();
              },
            }
          : {}),
      }),
    });
  }
  if (coworker?.webProviderOAuth) {
    push({
      name: "web-provider-oauth",
      basePath: "/",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createWebProviderOAuthRoutes({
        requireUser,
        service: coworker.webProviderOAuth,
      }),
    });
  }
  if (computerGateway && computerPolicy) {
    push({
      name: "computers",
      basePath: "/api/computers",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createComputerRoutes(
        computerGateway,
        computerPolicy,
        requireUser,
        agentProfileStore ? computerAccessCheck(agentProfileStore) : canUseBot,
        pageFrames,
        auditReader,
        coworker?.botBrowser
          ? createBotBrowser({
              ...coworker.botBrowser,
              gateway: computerGateway,
              ...(auditStore ? { auditStore } : {}),
              ...(agentProfileStore
                ? {
                    botName: async (actor, botId) =>
                      (await agentProfileStore.get(actor, botId))?.name ?? null,
                  }
                : {}),
            })
          : undefined,
        auditStore,
      ),
    });
    if (coworker?.boundaryWriter) {
      push({
        name: "computers-policy-translate",
        basePath: "/api/computers",
        trustTier: "admin-only",
        selfGuarded: true,
        router: createPolicyTranslateRoutes({
          requireUser,
          complete: coworker.boundaryWriter,
          ...(auditStore ? { auditStore } : {}),
        }),
      });
    }
  }
  if (hostAccessBroker) {
    push({
      name: "host-access",
      basePath: "/api/host-access",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createHostAccessRoutes({
        broker: hostAccessBroker,
        desktopToken: desktopHostToken,
        requireUser,
        canUseBot,
        auditStore,
        botName: agentProfileStore
          ? async (botId, actor) =>
              (await agentProfileStore.get(actor, botId))?.name ?? null
          : undefined,
      }),
    });
  }
  if (agentProfileStore) {
    push({
      name: "agents",
      basePath: "/api/agents",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createAgentRoutes(
        agentProfileStore,
        requireUser,
        auditStore,
        pluginStore
          ? {
              enabled:
                config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0,
              reachableFrom: (agentId) =>
                pluginStore.botsReachableFrom(agentId),
              canHandOn: (agentId) => pluginStore.agentCanHandOn(agentId),
            }
          : undefined,
        true,
        coworker?.shared?.use,
        { available: deploymentCanIsolate(config.computer) },
      ),
    });
    if (intentRouter) {
      push({
        name: "routing",
        basePath: "/api/route",
        trustTier: "authenticated",
        selfGuarded: true,
        router: createRoutingRoutes(
          createCoworkerRoutingService({
            store: agentProfileStore,
            router: intentRouter,
            auditStore,
            skillsFor: pluginStore
              ? async (agentId) =>
                  (await pluginStore.listForAgent(agentId)).skills.map(
                    (skill) => skill.slug,
                  )
              : undefined,
            reachableSystems: pluginStore
              ? async (agentId) => {
                  const granted = await pluginStore.listForAgent(agentId);
                  return [
                    ...new Set(
                      granted.tools.map(
                        (tool) =>
                          tool.toolName.replace(/^mcp__/, "").split("__")[0] ??
                          tool.toolName,
                      ),
                    ),
                  ];
                }
              : undefined,
          }),
          requireUser,
        ),
      });
    }
  }
  if (channelStore) {
    push({
      name: "channels",
      basePath: "/api/channels",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createChannelRoutes(
        channelStore,
        requireUser,
        channelEvents,
        auditStore,
        userPreferences,
      ),
    });
  }
  if (attachmentDatabase) {
    const channelAttachments = new Hono<{ Variables: AppVariables }>();
    channelAttachments.use(
      "*",
      bodyLimit({
        maxSize: UPLOAD_BODY_LIMIT_BYTES,
        onError: (context) =>
          context.json(
            {
              error: `That upload is larger than the ${(MAX_IMAGE_BYTES / (1024 * 1024)).toFixed(0)}MB limit.`,
            },
            413,
          ),
      }),
    );
    channelAttachments.route(
      "/",
      createChannelAttachmentRoutes(attachmentDatabase, requireUser),
    );
    push({
      name: "channel-attachments",
      basePath: "/api/channels",
      trustTier: "authenticated",
      selfGuarded: true,
      router: channelAttachments,
    });
    push({
      name: "attachments",
      basePath: "/api/attachments",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createAttachmentRoutes(attachmentDatabase, requireUser),
    });
  }
  if (routineStore) {
    push({
      name: "routines",
      basePath: "/api/routines",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createRoutineRoutes(routineStore, requireUser, {
        runner: routineRunner,
        auditStore,
      }),
    });
  }

  return { name: "domains-core", routes };
}
