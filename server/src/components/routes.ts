import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { BotAccessCheck } from "../agents/profile-policy";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import { DATA_FUNCTIONS, dataFunction } from "./functions";
import {
  createComponentAuditor,
  handlePostCall,
  handlePostDecision,
  handlePutCatalogue,
  readJsonBody,
} from "./route-handlers";
import {
  SandboxedNotFoundError,
  SandboxedPublicationRefusedError,
  type SandboxedStore,
} from "./sandboxed";
import {
  ComponentNotFoundError,
  type ComponentStore,
  SandboxedPublicationRequiredError,
} from "./store-types";

export { PERSONAL_GRANTED_BY } from "./route-handlers";

/**
 * Granting, publishing and asking whether a Bot may use a component.
 *
 * Reading is open to any signed-in person; changing is not. Deciding at call time (`/decision` and
 * `/call`) makes revoking a grant take effect immediately even against a stale tool snapshot.
 */
export function createComponentRoutes(
  store: ComponentStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  auditStore: AuditStore | undefined,
  canUseBot: BotAccessCheck,
  sandboxedStore?: SandboxedStore,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const audit = createComponentAuditor(auditStore);

  /** Everything a person needs to see the whole grant surface at once. */
  routes.get("/", requireUser, async (context) =>
    context.json({ components: await store.list() }),
  );

  /** A build announcing what it can draw; additive only, plus server-owned `followBuild`. */
  routes.put("/catalogue", requireUser, (context) =>
    handlePutCatalogue(context, { store, audit }),
  );

  /** What one Bot holds. Polled by the app to build the tools that Bot is offered. */
  routes.get("/for-agent/:agentId", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    if (!(await canUseBot(context.var.actor, agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    return context.json({ components: await store.listForAgent(agentId) });
  });

  /** May this Bot use this component (and its declared data functions), right now? */
  routes.post("/:name/decision", requireUser, (context) =>
    handlePostDecision(context, context.req.param("name"), {
      store,
      audit,
      canUseBot,
    }),
  );

  /** The data functions this build ships, for an administrator deciding what to grant. */
  routes.get("/functions", requireUser, (context) =>
    context.json({
      functions: DATA_FUNCTIONS.map((entry) => ({
        name: entry.name,
        description: entry.description,
        reads: entry.reads,
      })),
    }),
  );

  /** A component fetching its own data, enforcing both Bot grant and data-function grant. */
  routes.post("/:name/call", requireUser, (context) =>
    handlePostCall(context, context.req.param("name"), {
      store,
      audit,
      canUseBot,
    }),
  );

  routes.post("/:name/functions", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const body = await readJsonBody(context);
    const functionName =
      typeof body?.function === "string" ? body.function : "";
    if (!functionName || !dataFunction(functionName)) {
      return context.json(
        { error: "A function this deployment ships is required." },
        400,
      );
    }

    try {
      await store.grantFunction(name, functionName, context.var.actor.email);
    } catch (error) {
      if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }

    await audit(context, "component.function_granted", name, {
      function: functionName,
    });
    return context.json({ granted: true });
  });

  routes.delete("/:name/functions/:function", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const functionName = context.req.param("function");
    if (!functionName.trim()) {
      return context.json({ error: "A function is required." }, 400);
    }
    try {
      await store.revokeFunction(name, functionName);
    } catch (error) {
      if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }
    await audit(context, "component.function_revoked", name, {
      function: functionName,
    });
    return context.json({ revoked: true });
  });

  routes.post("/:name/grants", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const body = await readJsonBody(context);
    const agentId =
      typeof body?.agentId === "string" ? body.agentId.trim() : "";
    if (!agentId) {
      return context.json({ error: "The Bot is required." }, 400);
    }
    try {
      await store.grant(name, agentId);
    } catch (error) {
      if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }

    await audit(context, "component.granted", name, { bot: agentId });
    return context.json({ granted: true });
  });

  routes.delete("/:name/grants/:agentId", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const agentId = context.req.param("agentId");
    if (!agentId.trim()) {
      return context.json({ error: "The Bot is required." }, 400);
    }
    try {
      await store.revoke(name, agentId, context.var.actor.email);
    } catch (error) {
      if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }
    await audit(context, "component.revoked", name, { bot: agentId });
    return context.json({ revoked: true });
  });

  routes.post("/:name/publication", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const body = await readJsonBody(context);
    if (typeof body?.published !== "boolean") {
      return context.json({ error: "published must be true or false." }, 400);
    }
    const published = body.published;

    let recordedBySource = false;
    try {
      if (published) {
        await store.publish(name, context.var.actor.email);
      } else {
        await store.unpublish(name, context.var.actor.email);
      }
    } catch (error) {
      if (error instanceof SandboxedPublicationRequiredError) {
        if (!sandboxedStore) {
          return context.json(
            {
              error:
                "The playground source is unavailable, so the component was not published.",
            },
            409,
          );
        }
        try {
          if (published) {
            await sandboxedStore.publish(name, context.var.actor.email);
          } else {
            await sandboxedStore.unpublish(name, context.var.actor.email);
          }
          recordedBySource = true;
        } catch (sourceError) {
          if (sourceError instanceof SandboxedPublicationRefusedError) {
            return context.json({ error: sourceError.message }, 409);
          }
          if (sourceError instanceof SandboxedNotFoundError) {
            return context.json({ error: sourceError.message }, 404);
          }
          throw sourceError;
        }
      } else if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      } else {
        throw error;
      }
    }

    if (recordedBySource) return context.json({ published });

    await audit(
      context,
      published ? "component.published" : "component.unpublished",
      name,
      {},
    );
    return context.json({ published });
  });

  /** Edit the draft without affecting what models see until published. */
  routes.put("/:name/draft", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;

    const name = context.req.param("name");
    const body = await readJsonBody(context);
    const description =
      typeof body?.description === "string" ? body.description.trim() : "";
    if (!description) {
      return context.json({ error: "A description is required." }, 400);
    }

    try {
      await store.saveDraft(name, description, context.var.actor.email);
    } catch (error) {
      if (error instanceof ComponentNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }

    await audit(context, "component.draft_saved", name, {});
    return context.json({ saved: true });
  });

  return routes;
}
