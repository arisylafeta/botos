import { Hono, type MiddlewareHandler } from "hono";
import { createCapabilityChangeRoutes } from "../admin/capability-translate";
import { createNetworkAllowlistRoutes } from "../admin/network-routes";
import {
  createEnterpriseAdminRoutes,
  createProactiveAdminRoutes,
} from "../admin/routes";
import { sameToken } from "../agents/callback-token";
import {
  AuditQueryError,
  type AuditReader,
  type AuditStore,
  auditEventsToCsv,
  auditQueryFromUrl,
  DEPLOYMENT_INITIATOR,
  readAuditExportRows,
  recordAuditEvent,
} from "../audit";
import { type AppVariables, requireAdmin } from "../auth/guards";
import type { IdentityProviderStore } from "../auth/identity-provider-store";
import type { DeploymentConfig } from "../config";
import type { CredentialAdminService } from "../credentials";
import type { ModelCatalogueReader } from "../model-catalogue";
import { parsePageLimit } from "../paging";
import { MAX_PAGE, type PeopleStore } from "../people/store";
import type { RoutineRunner } from "../routines/runner";
import type { ModelCompleter } from "../routing/model";
import type { PackageStatusReader } from "../tenant-package";
import { defineRouteModule, type RouteModule } from "../transport/factory";
import type { ServerModule } from "./module";
import { createAdminCredentialRoutes } from "./routes-admin-credentials";

async function recordPersonEvent(
  auditStore: AuditStore | undefined,
  context: { var: AppVariables },
  eventType:
    | "person.role_changed"
    | "person.access_revoked"
    | "person.access_restored",
  person: { id: string; email: string },
  payload: Record<string, unknown>,
) {
  if (!auditStore) return;
  await recordAuditEvent(auditStore, {
    eventType,
    targetType: "person",
    targetId: person.id,
    actorUserId: context.var.actor.id,
    payload: { email: person.email, ...payload },
  });
}

export function createAdminCoreModule(deps: {
  config: DeploymentConfig;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  auditReader?: AuditReader;
  auditStore?: AuditStore;
  peopleStore?: PeopleStore;
  identityProviders?: IdentityProviderStore;
  credentialService?: CredentialAdminService;
  packageStatusReader?: PackageStatusReader;
  boundaryWriter?: ModelCompleter;
  models?: ModelCatalogueReader;
  routineRunner?: RoutineRunner;
}): ServerModule {
  const {
    config,
    requireUser,
    auditReader,
    auditStore,
    peopleStore,
    identityProviders,
    credentialService,
    packageStatusReader,
    boundaryWriter,
    models,
    routineRunner,
  } = deps;

  const admin = new Hono<{ Variables: AppVariables }>();

  admin.get("/status", requireUser, (context) => {
    const denied = requireAdmin(context);
    return denied ?? context.json({ status: "ok" });
  });

  admin.get("/audit-events", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!auditReader) {
      return context.json({ error: "Audit logging is not configured." }, 503);
    }
    try {
      const url = new URL(context.req.url);
      const format = url.searchParams.get("format");
      if (
        format !== null &&
        format !== "" &&
        format !== "json" &&
        format !== "csv"
      ) {
        return context.json(
          { error: 'Query parameter "format" must be "json" or "csv".' },
          400,
        );
      }
      if (format === "csv") {
        const query = auditQueryFromUrl(url);
        const { events, truncated } = await readAuditExportRows(
          auditReader,
          query,
        );
        if (auditStore) {
          const { cursor: _cursor, limit: _limit, ...filters } = query;
          await recordAuditEvent(auditStore, {
            eventType: "audit.exported",
            targetType: "audit_trail",
            actorUserId: context.var.actor.id,
            payload: { format: "csv", rows: events.length, truncated, filters },
          });
        }
        const day = new Date().toISOString().slice(0, 10);
        context.header("Content-Type", "text/csv; charset=utf-8");
        context.header(
          "Content-Disposition",
          `attachment; filename="audit-events-${day}.csv"`,
        );
        if (truncated) {
          context.header("X-Audit-Export-Truncated", String(events.length));
        }
        return context.body(auditEventsToCsv(events));
      }
      return context.json(await auditReader.list(auditQueryFromUrl(url)));
    } catch (error) {
      if (error instanceof AuditQueryError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  admin.get("/people", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }
    const url = new URL(context.req.url);
    const parsed = parsePageLimit(url.searchParams.get("limit"), MAX_PAGE);
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    const search = url.searchParams.get("search");
    if (search !== null && search.length > 200) {
      return context.json(
        { error: "A search of at most 200 characters is required." },
        400,
      );
    }
    const cursor = url.searchParams.get("cursor");
    return context.json(
      await peopleStore.list({
        ...(search ? { search } : {}),
        ...(cursor ? { cursor } : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      }),
    );
  });

  admin.post("/people/:userId/role", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }
    const body = await context.req.json().catch(() => null);
    const role = (body as { role?: unknown } | null)?.role;
    if (role !== "admin" && role !== "user") {
      return context.json(
        { error: "A role of admin or user is required." },
        400,
      );
    }
    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person)
      return context.json({ error: "That person is not here." }, 404);
    if (person.configuredAdmin && role !== "admin") {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they stay an administrator. Change the configuration instead.",
        },
        409,
      );
    }
    if (context.var.actor.id === userId && role !== "admin") {
      return context.json(
        { error: "You can't remove your own admin role." },
        409,
      );
    }
    if (person.role !== role) {
      await peopleStore.setRole(userId, role);
      await recordPersonEvent(
        auditStore,
        context,
        "person.role_changed",
        person,
        { from: person.role, to: role },
      );
    }
    return context.json({ person: await peopleStore.find(userId) });
  });

  admin.post("/people/:userId/access", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }
    const body = await context.req.json().catch(() => null);
    const revoked = (body as { revoked?: unknown } | null)?.revoked;
    if (typeof revoked !== "boolean") {
      return context.json({ error: "revoked must be true or false." }, 400);
    }
    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person)
      return context.json({ error: "That person is not here." }, 404);
    if (person.configuredAdmin && revoked) {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they cannot be removed here. Change the configuration instead.",
        },
        409,
      );
    }
    if (revoked && context.var.actor.id === userId) {
      return context.json({ error: "You cannot remove your own access." }, 409);
    }
    if (person.revoked !== revoked) {
      if (revoked) await peopleStore.revoke(userId, context.var.actor.id);
      else await peopleStore.restore(userId);
      await recordPersonEvent(
        auditStore,
        context,
        revoked ? "person.access_revoked" : "person.access_restored",
        person,
        {},
      );
    }
    if (revoked) await peopleStore.retireOwned(userId, context.var.actor.id);
    return context.json({ person: await peopleStore.find(userId) });
  });

  admin.get("/identity-providers", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!identityProviders) {
      return context.json(
        { error: "Identity providers are not available." },
        503,
      );
    }
    return context.json({ providers: await identityProviders.list() });
  });

  admin.delete(
    "/identity-providers/:providerId",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;
      if (!identityProviders) {
        return context.json(
          { error: "Identity providers are not available." },
          503,
        );
      }
      const providerId = context.req.param("providerId");
      const removed = await identityProviders.remove(providerId);
      if (!removed) {
        return context.json({ error: "There is no such provider." }, 404);
      }
      if (auditStore) {
        await recordAuditEvent(auditStore, {
          eventType: "identity_provider.removed",
          targetType: "identity_provider",
          targetId: providerId,
          actorUserId: context.var.actor.id,
          payload: { removedBy: context.var.actor.email },
        });
      }
      return context.json({ removed: true });
    },
  );

  const routes: RouteModule[] = [
    defineRouteModule({
      name: "admin-enterprise-network",
      basePath: "/api/admin/enterprise/network",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createNetworkAllowlistRoutes({
        requireUser,
        ...(boundaryWriter ? { complete: boundaryWriter } : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    }),
    defineRouteModule({
      name: "admin-enterprise-capabilities",
      basePath: "/api/admin/enterprise/capabilities",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createCapabilityChangeRoutes({
        requireUser,
        ...(boundaryWriter ? { complete: boundaryWriter } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    }),
    defineRouteModule({
      name: "admin-enterprise",
      basePath: "/api/admin/enterprise",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createEnterpriseAdminRoutes(requireUser),
    }),
    defineRouteModule({
      name: "admin-proactive",
      basePath: "/api/admin/proactive",
      trustTier: "admin-only",
      selfGuarded: true,
      router: createProactiveAdminRoutes(requireUser),
    }),
    defineRouteModule({
      name: "admin-core",
      basePath: "/api/admin",
      trustTier: "admin-only",
      selfGuarded: true,
      router: admin,
    }),
    ...createAdminCredentialRoutes({
      requireUser,
      credentialService,
      packageStatusReader,
      models,
    }),
  ];

  if (routineRunner) {
    const internalRoutines = new Hono();
    internalRoutines.post("/run", async (context) => {
      const offered = context.req.header("authorization");
      const expected = config.workerSharedSecret
        ? `Bearer ${config.workerSharedSecret}`
        : null;
      if (!expected || !offered || !sameToken(offered, expected)) {
        if (auditStore) {
          try {
            await recordAuditEvent(auditStore, {
              eventType: "routines.dispatch_refused",
              targetType: "worker",
              initiator: DEPLOYMENT_INITIATOR,
              payload: {
                reason: !expected
                  ? "unconfigured"
                  : !offered
                    ? "missing-header"
                    : "mismatch",
                note: "A worker's bearer secret did not check out, so no routine run was dispatched.",
              },
            });
          } catch (error) {
            console.error(
              JSON.stringify({
                type: "routine-dispatch-audit-write-failed",
                error: String(error),
              }),
            );
          }
        }
        return context.json({ error: "This endpoint is the worker's." }, 401);
      }
      const body = await context.req.json().catch(() => null);
      const routineRunId = (body as { routineRunId?: unknown } | null)
        ?.routineRunId;
      if (typeof routineRunId !== "string" || !routineRunId.trim()) {
        return context.json({ error: "A routineRunId is required." }, 400);
      }
      void routineRunner.run(routineRunId).catch(() => {});
      return context.json({ accepted: true }, 202);
    });
    routes.push(
      defineRouteModule({
        name: "internal-routines-run",
        basePath: "/internal/routines",
        trustTier: "machine-callback",
        selfGuarded: true,
        router: internalRoutines,
      }),
    );
  }

  return { name: "admin-core", routes };
}
