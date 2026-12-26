import { type Env, Hono, type MiddlewareHandler, type Schema } from "hono";
import { computerAccessCheck } from "../agents/computer-access";
import type { BotAccessCheck } from "../agents/profile-policy";
import { createReviewerGuidanceRoutes } from "../approvals/reviewer-guidance";
import { createApprovalRoutes } from "../approvals/routes";
import { createApprovalRuleDraftRoutes } from "../approvals/rule-translate";
import type { AppVariables } from "../auth/guards";
import { createGroupRoutes, type GroupConversations } from "../channels/group";
import { createComponentRoutes } from "../components/routes";
import { createMemoryRoutes } from "../memory/routes";
import { createPasswordRoutes, createSignInRoutes } from "../passwords/routes";
import { createAppGrantDraftRoutes } from "../plugins/grant-translate";
import { createPluginRoutes } from "../plugins/routes";
import { createSharedUseRoutes } from "../plugins/shared-use-routes";
import { createSkillMarketplaceRoutes } from "../plugins/skill-marketplace-routes";
import { createProactiveRoutes } from "../proactive/routes";
import { createGithubResponsibilityRoutes } from "../responsibilities/github";
import { createResponsibilityRoutes } from "../responsibilities/routes";
import { createTaskRoutes } from "../tasks/routes";
import { createTeamBotRoutes } from "../team-bots/routes";
import {
  defineRouteModule,
  type RouteModule,
  type RouteModuleSpec,
} from "../transport/factory";
import type { LegacyAppServices } from "./compat-types";
import type { ServerModule } from "./module";
import { createBotsAndDeliveryModule } from "./routes-bots";
import {
  createPrimaryDomainModule,
  UPLOAD_BODY_LIMIT_BYTES,
} from "./routes-domains";

export { UPLOAD_BODY_LIMIT_BYTES };

/**
 * Dedicated Groups ServerModule preserving `server/src/channels/group.ts` verbatim.
 */
export function createGroupsModule(
  groups: GroupConversations,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): ServerModule {
  return {
    name: "groups",
    routes: [
      defineRouteModule({
        name: "groups",
        basePath: "/api/groups",
        trustTier: "authenticated",
        selfGuarded: true,
        router: createGroupRoutes(groups, requireUser),
      }),
    ],
  };
}

export function createDomainModules(
  deps: LegacyAppServices,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): ServerModule[] {
  const {
    config,
    auditReader,
    auditStore,
    agentProfileStore,
    componentStore,
    pluginStore,
    peopleStore,
    composio,
    coworker,
  } = deps;

  const canUseBot: BotAccessCheck = agentProfileStore
    ? async (actor, botId) =>
        (await agentProfileStore.get(actor, botId)) !== null
    : async () => true;

  const modules: ServerModule[] = [
    createPrimaryDomainModule(deps, requireUser, canUseBot),
    createBotsAndDeliveryModule(deps, requireUser),
  ];
  if (coworker?.groups) {
    modules.push(createGroupsModule(coworker.groups, requireUser));
  }

  const tailRoutes: RouteModule[] = [];
  const push = <E extends Env, S extends Schema, P extends string>(
    route: RouteModuleSpec<E, S, P>,
  ) => {
    tailRoutes.push(defineRouteModule(route));
  };

  if (coworker?.teamBots) {
    push({
      name: "team-bots",
      basePath: "/api/team-bots",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createTeamBotRoutes(
        coworker.teamBots,
        requireUser,
        coworker.shared?.use,
      ),
    });
  }
  if (coworker?.shared && auditStore) {
    push({
      name: "approvals-shared-use",
      basePath: "/api/approvals/shared-use",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createSharedUseRoutes(
        coworker.shared.use,
        requireUser,
        auditStore,
      ),
    });
  }
  if (coworker?.approvals && coworker.approvalRules) {
    push({
      name: "approvals-team-rules",
      basePath: "/api/approvals/team/rules",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createApprovalRuleDraftRoutes({
        requireUser,
        service: coworker.approvals,
        vocabulary: coworker.approvalRules.vocabulary,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    });
  }
  if (coworker?.approvals) {
    push({
      name: "approvals-team-guidance",
      basePath: "/api/approvals/team/guidance",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createReviewerGuidanceRoutes({
        requireUser,
        service: coworker.approvals,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
      }),
    });
    push({
      name: "approvals",
      basePath: "/api/approvals",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createApprovalRoutes(coworker.approvals, requireUser),
    });
  }
  if (coworker?.passwords) {
    push({
      name: "sign-in-requests",
      basePath: "/api/sign-in-requests",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createSignInRoutes(
        coworker.passwords,
        requireUser,
        agentProfileStore ? computerAccessCheck(agentProfileStore) : canUseBot,
      ),
    });
    push({
      name: "passwords",
      basePath: "/api/passwords",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createPasswordRoutes(coworker.passwords, requireUser),
    });
  }
  if (coworker?.proactive) {
    push({
      name: "proactive",
      basePath: "/api/proactive",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createProactiveRoutes(
        coworker.proactive.store,
        coworker.proactive.engine,
        requireUser,
      ),
    });
  }
  if (coworker?.tasks) {
    push({
      name: "tasks",
      basePath: "/api/tasks",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createTaskRoutes(
        coworker.tasks.store,
        coworker.tasks.runner,
        requireUser,
      ),
    });
  }
  if (coworker?.memory) {
    push({
      name: "memory",
      basePath: "/api/memory",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createMemoryRoutes(
        coworker.memory.store,
        coworker.memory.ingestion,
        requireUser,
      ),
    });
  }
  if (coworker?.responsibilities) {
    const { store, engine, bindings } = coworker.responsibilities;
    push({
      name: "responsibilities",
      basePath: "/api/responsibilities",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createResponsibilityRoutes(
        store,
        engine,
        requireUser,
        bindings,
        coworker.responsibilities.triggers,
        coworker.shared?.use,
      ),
    });
    if (coworker.responsibilities.triggers) {
      push({
        name: "event-triggers",
        basePath: "/api/events/triggers",
        trustTier: "machine-callback",
        selfGuarded: true,
        router: coworker.responsibilities.triggers.ingressRoutes,
      });
      if (coworker.responsibilities.triggers.emailRoutes) {
        push({
          name: "event-email",
          basePath: "/api/events/email",
          trustTier: "machine-callback",
          selfGuarded: true,
          router: coworker.responsibilities.triggers.emailRoutes,
        });
      }
    }
    push({
      name: "event-github",
      basePath: "/api/events/github",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createGithubResponsibilityRoutes({
        bindingFor: bindings.githubBindingFor,
        ingest: (event) => engine.ingest(event),
      }),
    });
  }
  if (componentStore) {
    push({
      name: "components",
      basePath: "/api/components",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createComponentRoutes(
        componentStore,
        requireUser,
        auditStore,
        canUseBot,
      ),
    });
  }
  if (pluginStore) {
    push({
      name: "plugins-grant-draft",
      basePath: "/api/plugins",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createAppGrantDraftRoutes({
        requireUser,
        store: pluginStore,
        ...(coworker?.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    });
    push({
      name: "skills-marketplace",
      basePath: "/",
      trustTier: "authenticated",
      selfGuarded: true,
      router: createSkillMarketplaceRoutes({
        store: pluginStore,
        requireUser,
      }),
    });
    push({
      name: "plugins",
      basePath: "/api/plugins",
      trustTier: "machine-callback",
      selfGuarded: true,
      router: createPluginRoutes(
        pluginStore,
        requireUser,
        canUseBot,
        {
          encryptionKey: config.keyEncryptionKey,
          personHasAccess: async (userId) => {
            if (!peopleStore) return false;
            const person = await peopleStore.find(userId);
            return person !== undefined && !person.revoked;
          },
          botsMayCallBack: true,
          publicUrl: config.publicUrl,
          appUrl: config.appUrl,
        },
        composio,
        coworker?.shared,
      ),
    });
  }

  if (deps._legacySandboxedStore) {
    const retiredSandboxed = new Hono<{ Variables: AppVariables }>().all(
      "*",
      requireUser,
      (c) =>
        c.json(
          {
            error:
              "Legacy sandboxed components have been retired in favor of Workspace Artifacts (/api/artifacts).",
          },
          410,
        ),
    );
    push({
      name: "sandboxed-retired",
      basePath: "/api/sandboxed",
      trustTier: "authenticated",
      selfGuarded: true,
      router: retiredSandboxed,
    });
  }

  if (tailRoutes.length > 0) {
    modules.push({ name: "domains-extended", routes: tailRoutes });
  }
  return modules;
}
