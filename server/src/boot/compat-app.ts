import { Hono, type MiddlewareHandler } from "hono";
import { createDevRequireUser } from "../auth/dev-actor";
import {
  type AppVariables,
  createRequireUser,
  requireAdmin,
} from "../auth/guards";
import type { DeploymentConfig } from "../config";
import { mountDesktopConnectionFailure } from "../desktop-connection-failure";
import { mountProviderOAuthProxy } from "../provider-oauth";
import {
  createOriginGuard,
  createSingleUserGate,
  type FrontDoorBindings,
} from "../request-trust";
import { type AppEnv, defineRouteModule } from "../transport/factory";
import { createV2Routes } from "../v2";
import type { LegacyAppServices, LegacyCreateAppTail } from "./compat-types";
import type { CreateAppOptions, ServerModule } from "./module";
import { createAdminCoreModule } from "./routes-admin";
import {
  createEditionAndAuthModule,
  createEnterpriseGateModule,
  createPublicCoreModule,
  createSpaStaticModule,
} from "./routes-core";
import { createDomainModules } from "./routes-coworker";
import { createUserCoreModule } from "./routes-user";

const SINGLE_USER_PUBLIC_PREFIXES = [
  "/api/capabilities",
  "/api/copilotkit/info",
  "/api/delivery/webhooks",
  "/api/events/",
  "/api/desktop/connection-failure",
  "/api/model-provider/",
];

function isSingleUserGateExempt(request: Request): boolean {
  try {
    const pathname = new URL(request.url).pathname;
    return SINGLE_USER_PUBLIC_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix),
    );
  } catch {
    return false;
  }
}

export function unpackLegacyArgs(
  config: DeploymentConfig,
  tail: LegacyCreateAppTail,
): LegacyAppServices {
  const [
    auth,
    roleRepository,
    auditReader,
    credentialService,
    packageStatusReader,
    copilotHandler,
    computerGateway,
    computerPolicy,
    agentProfileStore,
    channelStore,
    channelEvents,
    auditStore,
    componentStore,
    pluginStore,
    _legacySandboxedStore,
    threadIdentity,
    peopleStore,
    identityProviders,
    intentRouter,
    pageFrames,
    routineRunner,
    routineStore,
    onboardingStore,
    userInstructions,
    attachmentDatabase,
    hostAccessBroker,
    desktopHostToken,
    _legacyDeploymentToolCaller,
    composio,
    modelProviderProxy,
    userPreferences,
    voiceSessions,
    _legacyLearning,
    coworker,
    _legacySelfHostBanner,
    identity,
    identityGithubCallback,
    profileStore,
  ] = tail;
  return {
    config,
    auth,
    roleRepository,
    auditReader,
    credentialService,
    packageStatusReader,
    copilotHandler,
    computerGateway,
    computerPolicy,
    agentProfileStore,
    channelStore,
    channelEvents,
    auditStore,
    componentStore,
    pluginStore,
    _legacySandboxedStore,
    threadIdentity,
    peopleStore,
    identityProviders,
    intentRouter,
    pageFrames,
    routineRunner,
    routineStore,
    onboardingStore,
    userInstructions,
    attachmentDatabase,
    hostAccessBroker,
    desktopHostToken,
    _legacyDeploymentToolCaller,
    composio,
    modelProviderProxy,
    userPreferences,
    voiceSessions,
    _legacyLearning,
    coworker,
    _legacySelfHostBanner,
    identity,
    identityGithubCallback,
    profileStore,
  };
}

export function buildCreateAppOptionsFromLegacy(
  deps: LegacyAppServices,
  appRef: () => Hono<AppEnv>,
): CreateAppOptions {
  const { config, auth, roleRepository } = deps;
  const authenticationUnavailable: MiddlewareHandler<{
    Variables: AppVariables;
  }> = async (context) =>
    context.json({ error: "No identity provider is configured." }, 503);

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> =
    config.singleUser
      ? createDevRequireUser(config.singleUserAccess)
      : auth && roleRepository
        ? createRequireUser(auth, roleRepository)
        : authenticationUnavailable;

  const requireAdminMiddleware: MiddlewareHandler<{
    Variables: AppVariables;
  }> = async (context, next) => {
    let passedUser = false;
    const userRes = await requireUser(context, async () => {
      passedUser = true;
    });
    if (!passedUser) return userRes;
    const denied = requireAdmin(context);
    if (denied) return denied;
    return next();
  };

  const passthrough: MiddlewareHandler = async (_c, next) => next();

  const machineCallbackRoutes = [];
  if (deps.desktopHostToken) {
    const desktopRouter = new Hono<AppEnv>();
    mountDesktopConnectionFailure(desktopRouter, deps.desktopHostToken);
    machineCallbackRoutes.push(
      defineRouteModule({
        name: "desktop-connection-failure",
        basePath: "/",
        trustTier: "machine-callback",
        selfGuarded: true,
        router: desktopRouter,
      }),
    );
  }
  if (deps.modelProviderProxy) {
    const proxyRouter = new Hono<AppEnv>();
    mountProviderOAuthProxy(proxyRouter, deps.modelProviderProxy);
    machineCallbackRoutes.push(
      defineRouteModule({
        name: "provider-oauth-proxy",
        basePath: "/",
        trustTier: "machine-callback",
        selfGuarded: true,
        router: proxyRouter,
      }),
    );
  }

  const modules: ServerModule[] = [
    ...(machineCallbackRoutes.length > 0
      ? [{ name: "machine-callbacks", routes: machineCallbackRoutes }]
      : []),
    createPublicCoreModule({
      config,
      identityProviders: deps.identityProviders,
    }),
    createEditionAndAuthModule({
      config,
      auth,
      roleRepository,
      auditStore: deps.auditStore,
    }),
    createEnterpriseGateModule({ requireUser, auth }),
    createAdminCoreModule({
      config,
      requireUser,
      auditReader: deps.auditReader,
      auditStore: deps.auditStore,
      peopleStore: deps.peopleStore,
      identityProviders: deps.identityProviders,
      credentialService: deps.credentialService,
      packageStatusReader: deps.packageStatusReader,
      boundaryWriter: deps.coworker?.boundaryWriter,
      models: deps.coworker?.models,
      routineRunner: deps.routineRunner,
    }),
    createUserCoreModule({
      config,
      requireUser,
      profileStore: deps.profileStore,
      onboardingStore: deps.onboardingStore,
      userPreferences: deps.userPreferences,
      userInstructions: deps.userInstructions,
      identity: deps.identity,
      identityGithubCallback: deps.identityGithubCallback,
      slackLinking: Boolean(
        deps.coworker?.delivery?.webhooks.slack &&
          deps.coworker.delivery.webhooks.identity,
      ),
      auditStore: deps.auditStore,
      threadIdentity: deps.threadIdentity,
    }),
    ...createDomainModules(deps, requireUser),
    {
      name: "api-v2",
      routes: [
        defineRouteModule({
          name: "api-v2",
          basePath: "/api/v2",
          trustTier: "machine-callback",
          publicApi: true,
          selfGuarded: true,
          router: createV2Routes({
            config,
            requireUser,
            v1Fetch: (request, env) =>
              appRef().fetch(
                request,
                env && typeof env === "object"
                  ? (env as Partial<FrontDoorBindings>)
                  : undefined,
              ),
            auth,
            peopleStore: deps.peopleStore,
            onboardingStore: deps.onboardingStore,
            profileStore: deps.profileStore,
            userInstructions: deps.userInstructions,
            userPreferences: deps.userPreferences,
            identityProviders: deps.identityProviders,
            agentProfileStore: deps.agentProfileStore,
            channelStore: deps.channelStore,
            channelEvents: deps.channelEvents,
            auditStore: deps.auditStore,
            identity: deps.identity,
            hasComputerGateway: Boolean(deps.computerGateway),
            hasBuiltInBots: Boolean(deps.agentProfileStore),
            coworker: deps.coworker
              ? {
                  setup: deps.coworker.setup,
                  models: deps.coworker.models,
                  modelChoices: deps.coworker.modelChoices,
                  lifecycle: deps.coworker.lifecycle,
                  groups: deps.coworker.groups,
                }
              : undefined,
          }),
        }),
      ],
    },
  ];

  const spaModule = createSpaStaticModule(config.appDistDir);
  if (spaModule) modules.push(spaModule);

  return {
    config,
    modules,
    trustGuards: {
      originGuard: createOriginGuard(config),
      singleUserGate: config.singleUser
        ? createSingleUserGate(config.singleUserAccess, isSingleUserGateExempt)
        : passthrough,
    },
    authMiddleware: {
      authenticated: requireUser,
      "org-scoped": requireUser,
      "admin-only": requireAdminMiddleware,
      "machine-callback": passthrough,
    },
  };
}
