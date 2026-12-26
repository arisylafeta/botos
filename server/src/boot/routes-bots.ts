import type { Env, MiddlewareHandler, Schema } from "hono";
import { createBotAvatarRoutes } from "../agents/avatar-png";
import { createBotLifecycleRoutes } from "../agents/lifecycle-routes";
import type { AppVariables } from "../auth/guards";
import {
  createBackgroundAgentRoutes,
  createBotBackgroundAgentRoutes,
} from "../background-agents";
import { createBotDockRoutes } from "../bot-dock";
import {
  browserConnectionRevoked,
  createBrowserRoutes,
} from "../browser/routes";
import { createModelChoiceRoutes } from "../channels/model-choice";
import {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "../delivery/routes";
import { createWebPushRoutes } from "../delivery/web-push";
import { createModelRoutes } from "../model-catalogue";
import { createRequireRecorder } from "../recorder/guard";
import { createRecorderRoutes } from "../recorder/routes";
import { createSetupRoutes } from "../setup/checklist";
import {
  defineRouteModule,
  type RouteModule,
  type RouteModuleSpec,
} from "../transport/factory";
import type { LegacyAppServices } from "./compat-types";
import type { ServerModule } from "./module";

export function createBotsAndDeliveryModule(
  deps: LegacyAppServices,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): ServerModule {
  const { config, auditStore, desktopHostToken, coworker } = deps;
  const routes: RouteModule[] = [];
  const push = <E extends Env, S extends Schema, P extends string>(
    route: RouteModuleSpec<E, S, P>,
  ) => {
    routes.push(defineRouteModule(route));
  };

  if (coworker?.delivery) {
    push({
      name: "delivery-webhooks",
      basePath: "/api/delivery/webhooks",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createDeliveryWebhookRoutes(coworker.delivery.webhooks),
    });
    push({
      name: "delivery",
      basePath: "/api/delivery",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createDeliveryRoutes({
        ...coworker.delivery.authenticated,
        requireUser,
      }),
    });
  }
  if (coworker?.recorder) {
    push({
      name: "recorder",
      basePath: "/api/recorder",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createRecorderRoutes({
        ...coworker.recorder,
        ...(coworker.browser
          ? { onRevoked: browserConnectionRevoked(coworker.browser) }
          : {}),
        requireUser,
        requireRecorder: createRequireRecorder(
          coworker.recorder.resolve,
          coworker.recorder.onRefused,
        ),
        auditStore,
      }),
    });
  }
  if (coworker?.browser) {
    push({
      name: "browser",
      basePath: "/api/browser",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createBrowserRoutes({
        ...coworker.browser,
        requireUser,
        auditStore,
      }),
    });
  }
  if (coworker?.botAvatar) {
    push({
      name: "bot-avatar",
      basePath: "/api/bots",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createBotAvatarRoutes({
        secret: config.auth?.secret ?? config.keyEncryptionKey,
        requireUser,
        resolveAvatar: coworker.botAvatar.resolveAvatar,
        resolveAvatarSeed: coworker.botAvatar.resolveAvatarSeed,
      }),
    });
  }
  if (coworker?.botDock) {
    push({
      name: "bot-dock",
      basePath: "/api/bots",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createBotDockRoutes({ ...coworker.botDock, requireUser }),
    });
  }
  if (coworker?.backgroundAgents) {
    push({
      name: "background-agents",
      basePath: "/api/background-agents",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createBackgroundAgentRoutes({
        ...coworker.backgroundAgents,
        desktopHostToken:
          coworker.backgroundAgents.desktopHostToken ?? desktopHostToken,
        requireUser,
        enabled: config.backgroundAgentsEnabled,
      }),
    });
    push({
      name: "bot-background-agents",
      basePath: "/api/bots",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createBotBackgroundAgentRoutes({
        store: coworker.backgroundAgents.store,
        requireUser,
        enabled: config.backgroundAgentsEnabled,
      }),
    });
  }
  if (coworker?.webPush) {
    push({
      name: "web-push",
      basePath: "/api/push",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createWebPushRoutes({
        service: coworker.webPush.service,
        requireUser,
        findFirstBot: coworker.webPush.findFirstBot,
      }),
    });
  }
  if (coworker?.lifecycle) {
    push({
      name: "bot-lifecycle",
      basePath: "/api/bots",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createBotLifecycleRoutes(coworker.lifecycle, requireUser),
    });
  }
  if (coworker?.setup) {
    push({
      name: "setup",
      basePath: "/api/setup",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createSetupRoutes(coworker.setup, requireUser),
    });
  }
  if (coworker?.models) {
    push({
      name: "models",
      basePath: "/api/models",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createModelRoutes(coworker.models, requireUser),
    });
  }
  if (coworker?.modelChoices) {
    push({
      name: "model-choices",
      basePath: "/api/channels",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createModelChoiceRoutes(coworker.modelChoices, requireUser),
    });
  }

  return { name: "bots-and-delivery", routes };
}
