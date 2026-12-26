import { Hono, type MiddlewareHandler } from "hono";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { ThreadIdentity } from "../channels/thread-identity";
import type { DeploymentConfig } from "../config";
import { identityRoutes } from "../identity/routes";
import type { IdentityStore } from "../identity/store";
import type { OnboardingStore } from "../people/onboarding";
import { createProfileRoutes, type ProfileStore } from "../people/profile";
import { defineRouteModule, type RouteModule } from "../transport/factory";
import {
  INSTRUCTIONS_LIMIT,
  InstructionsTooLongError,
  type UserInstructionsStore,
} from "../user-instructions";
import type { UserPreferencesStore } from "../user-preferences";
import { userPreferencesRoutes } from "../user-preferences-routes";
import type { ServerModule } from "./module";

export function createUserCoreModule(deps: {
  config: DeploymentConfig;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  profileStore?: ProfileStore;
  onboardingStore?: OnboardingStore;
  userPreferences?: UserPreferencesStore;
  userInstructions?: UserInstructionsStore;
  identity?: IdentityStore;
  identityGithubCallback?: Hono<{ Variables: AppVariables }>;
  slackLinking: boolean;
  auditStore?: AuditStore;
  threadIdentity?: ThreadIdentity;
}): ServerModule {
  const {
    config,
    requireUser,
    profileStore,
    onboardingStore,
    userPreferences,
    userInstructions,
    identity,
    identityGithubCallback,
    slackLinking,
    auditStore,
    threadIdentity,
  } = deps;

  const meRouter = new Hono<{ Variables: AppVariables }>();
  meRouter.get("/", requireUser, async (context) =>
    context.json({
      user: {
        ...context.var.actor,
        ...(profileStore ? await profileStore.read(context.var.actor.id) : {}),
        onboarding: onboardingStore
          ? await onboardingStore.status(context.var.actor.id)
          : null,
      },
      version: config.version ?? null,
    }),
  );
  meRouter.route("/profile", createProfileRoutes(requireUser, profileStore));
  meRouter.post("/onboarding", requireUser, async (context) => {
    if (!onboardingStore) {
      return context.json({ error: "Onboarding is not available." }, 503);
    }
    const body = (await context.req.json().catch(() => undefined)) as
      | { step?: unknown; completed?: unknown }
      | undefined;
    if (body?.completed === true) {
      await onboardingStore.complete(context.var.actor.id);
    } else if (
      typeof body?.step === "number" &&
      Number.isInteger(body.step) &&
      body.step >= 0 &&
      body.step <= 2_147_483_647
    ) {
      await onboardingStore.setStep(context.var.actor.id, body.step);
    } else {
      return context.json(
        { error: "Send the step to move to, or completed: true." },
        400,
      );
    }
    return context.json({
      onboarding: await onboardingStore.status(context.var.actor.id),
    });
  });

  const instructionsRouter = new Hono<{ Variables: AppVariables }>();
  instructionsRouter.get("/", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }
    return context.json({
      instructions: (await userInstructions.read(context.var.actor.id)) ?? "",
    });
  });
  instructionsRouter.put("/", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }
    const body = (await context.req.json().catch(() => undefined)) as
      | { instructions?: unknown }
      | undefined;
    if (typeof body?.instructions !== "string") {
      return context.json({ error: "Send the instructions to save." }, 400);
    }
    let saved: string;
    try {
      saved = await userInstructions.write(
        context.var.actor.id,
        body.instructions,
      );
    } catch (error) {
      if (error instanceof InstructionsTooLongError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
    if (auditStore) {
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "user_instructions",
        targetId: context.var.actor.id,
        actorUserId: context.var.actor.id,
        payload: {
          change: saved === "" ? "instructions_cleared" : "instructions_saved",
          characters: saved.length,
          limit: INSTRUCTIONS_LIMIT,
        },
      });
    }
    return context.json({ instructions: saved });
  });

  const routes: RouteModule[] = [
    defineRouteModule({
      name: "me",
      basePath: "/api/me",
      trustTier: "authenticated",
      selfGuarded: true,
      router: meRouter,
    }),
    defineRouteModule({
      name: "settings-preferences",
      basePath: "/api/settings/preferences",
      trustTier: "authenticated",
      selfGuarded: true,
      router: userPreferencesRoutes(requireUser, userPreferences),
    }),
    defineRouteModule({
      name: "settings-instructions",
      basePath: "/api/settings/instructions",
      trustTier: "authenticated",
      selfGuarded: true,
      router: instructionsRouter,
    }),
  ];

  if (identityGithubCallback) {
    const cb = new Hono<{ Variables: AppVariables }>();
    cb.use("*", requireUser);
    cb.route("/", identityGithubCallback);
    routes.push(
      defineRouteModule({
        name: "identity-github-callback",
        basePath: "/api/identity/github/callback",
        trustTier: "authenticated",
        selfGuarded: true,
        router: cb,
      }),
    );
  }

  routes.push(
    defineRouteModule({
      name: "identity",
      basePath: "/api/identity",
      trustTier: "authenticated",
      selfGuarded: true,
      router: identityRoutes(requireUser, identity, auditStore, {
        slackLinking,
        github:
          identityGithubCallback && config.githubApp && config.publicUrl
            ? {
                clientId: config.githubApp.clientId,
                publicUrl: config.publicUrl,
                encryptionKey: config.keyEncryptionKey,
              }
            : undefined,
      }),
    }),
  );

  const copilotInfo = new Hono().get("/", (c) =>
    c.json({ ok: true, mode: "botos-ai-sdk", agents: {} }),
  );
  routes.push(
    defineRouteModule({
      name: "copilotkit-info",
      basePath: "/api/copilotkit/info",
      trustTier: "public-allowlisted",
      router: copilotInfo,
    }),
  );

  if (threadIdentity) {
    const mint = new Hono<{ Variables: AppVariables }>();
    mint.post("/mint", requireUser, (context) =>
      context.json({ threadId: threadIdentity.mint() }),
    );
    routes.push(
      defineRouteModule({
        name: "threads-mint",
        basePath: "/api/threads",
        trustTier: "authenticated",
        selfGuarded: true,
        router: mint,
      }),
    );
  }

  return { name: "user-core", routes };
}
