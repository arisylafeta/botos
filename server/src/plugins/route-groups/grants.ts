import { z } from "zod";
import { PERSON_INITIATOR } from "../../audit";
import { approveOwnersSharedUse } from "../owner-grants";
import {
  CatalogueEntryUnknownError,
  isDeploymentFault,
  PluginRefusedError,
} from "../store";
import type { PluginRouteContext } from "./context";
import {
  asGrantKind,
  createGrantRefusalHelpers,
  sharedGrantApproval,
} from "./grants-policy";

export { sharedGrantApproval };

export function mountGrantRoutes(ctx: PluginRouteContext) {
  const {
    routes,
    store,
    requireUser,
    canUseBot,
    shared,
    actorEmail,
    skillActor,
  } = ctx;
  const { enablementRefusal, revokeRefusal } = createGrantRefusalHelpers(ctx);

  routes.post("/grants", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      kind?: unknown;
      ref?: string;
      agentId?: string;
      approval?: unknown;
    } | null;
    const kind = asGrantKind(body?.kind);
    if (
      !kind ||
      typeof body?.ref !== "string" ||
      !body.ref.trim() ||
      typeof body.agentId !== "string" ||
      !body.agentId.trim()
    ) {
      return context.json(
        { error: "A kind, a ref and a Bot are required." },
        400,
      );
    }
    const grantRef = body.ref.trim();
    const grantAgentId = body.agentId.trim();
    const refusal = await enablementRefusal(
      context,
      kind,
      grantRef,
      grantAgentId,
      "grant",
    );
    if (refusal) return context.json({ error: refusal }, 403);
    const asOwner = kind === "mcp" && !skillActor(context).isAdmin;
    const decided =
      kind === "mcp" && !asOwner
        ? await sharedGrantApproval(
            { store, shared },
            grantRef,
            grantAgentId,
            body?.approval,
          )
        : null;
    if (decided === "unreadable") {
      return context.json(
        { error: "That approval is not one this deployment can read." },
        400,
      );
    }
    await store.grant(
      kind,
      grantRef,
      grantAgentId,
      actorEmail(context),
      asOwner ? "owner" : "admin",
    );
    if (decided?.approval && shared) {
      await shared.use.setApproval({
        botId: grantAgentId,
        serverId: decided.appId,
        approval: decided.approval,
        by: context.var.actor.id,
      });
    }
    if (asOwner && shared) {
      await approveOwnersSharedUse(store, shared.use, {
        botId: grantAgentId,
        serverId: grantRef.split("/")[0] ?? "",
        ownerId: context.var.actor.id,
      });
    }
    return context.json({ ok: true });
  });

  routes.delete("/grants", requireUser, async (context) => {
    const kind = asGrantKind(context.req.query("kind"));
    const ref = context.req.query("ref");
    const agentId = context.req.query("agentId");
    if (
      !kind ||
      typeof ref !== "string" ||
      !ref.trim() ||
      typeof agentId !== "string" ||
      !agentId.trim()
    ) {
      return context.json(
        { error: "A kind, a ref and a Bot are required." },
        400,
      );
    }
    const trimmedRef = ref.trim();
    const trimmedAgentId = agentId.trim();
    const refusal = await revokeRefusal(
      context,
      kind,
      trimmedRef,
      trimmedAgentId,
    );
    if (refusal) return context.json({ error: refusal }, 403);
    if (kind === "mcp" && !skillActor(context).isAdmin) {
      await store.revokeOwnerGrant(
        trimmedRef,
        trimmedAgentId,
        actorEmail(context),
      );
    } else {
      await store.revoke(kind, trimmedRef, trimmedAgentId, actorEmail(context));
    }
    return context.json({ ok: true });
  });

  const refList = z.array(z.string().trim().min(1).max(300)).max(2000);
  const changeInput = z.strictObject({
    add: refList,
    remove: refList,
    authoring: z
      .strictObject({
        source: z.literal("english"),
        text: z.string().trim().min(1).max(2000),
      })
      .optional(),
    approval: z.unknown().optional(),
  });

  routes.post(
    "/for/:agentId/apps/:app/grants",
    requireUser,
    async (context) => {
      const agentId = context.req.param("agentId");
      const app = context.req.param("app");
      const parsed = changeInput.safeParse(
        await context.req.json().catch(() => null),
      );
      if (!parsed.success) {
        return context.json(
          {
            error:
              "Send the actions to turn on and off as add and remove, each a list of refs.",
          },
          400,
        );
      }
      const add = [...new Set(parsed.data.add)];
      const remove = [...new Set(parsed.data.remove)];
      if (add.length + remove.length === 0) {
        return context.json({ error: "There's nothing to change." }, 400);
      }
      const foreign = [...add, ...remove].find(
        (ref) => !ref.startsWith(`${app}/`),
      );
      if (foreign) {
        return context.json(
          { error: `${foreign} isn't one of ${app}'s actions.` },
          400,
        );
      }
      if (add.some((ref) => remove.includes(ref))) {
        return context.json(
          { error: "An action can't be turned on and off in one change." },
          400,
        );
      }
      const problems: { ref: string; error: string }[] = [];
      for (const ref of add) {
        const refusal = await enablementRefusal(
          context,
          "mcp",
          ref,
          agentId,
          "grant",
        );
        if (refusal) problems.push({ ref, error: refusal });
      }
      for (const ref of remove) {
        const refusal = await revokeRefusal(context, "mcp", ref, agentId);
        if (refusal) problems.push({ ref, error: refusal });
      }
      if (problems.length > 0) {
        return context.json({ error: problems[0]?.error ?? "", problems }, 403);
      }
      if (add.length > 0) {
        const offered = new Set(
          (await store.appTools(app)).map((tool) => tool.ref),
        );
        const unknown = add.filter((ref) => !offered.has(ref));
        if (unknown.length > 0) {
          return context.json(
            {
              error: `${unknown.join(", ")} ${unknown.length === 1 ? "isn't an action" : "aren't actions"} this app offers now.`,
              problems: unknown.map((ref) => ({
                ref,
                error: `${ref} isn't an action this app offers now.`,
              })),
            },
            400,
          );
        }
      }
      const asOwner = !skillActor(context).isAdmin;
      const first = add[0];
      const decided =
        first && !asOwner
          ? await sharedGrantApproval(
              { store, shared },
              first,
              agentId,
              parsed.data.approval,
            )
          : null;
      if (decided === "unreadable") {
        return context.json(
          { error: "That approval is not one this deployment can read." },
          400,
        );
      }
      const by = actorEmail(context);
      for (const ref of add) {
        await store.grant("mcp", ref, agentId, by, asOwner ? "owner" : "admin");
      }
      if (decided?.approval && shared) {
        await shared.use.setApproval({
          botId: agentId,
          serverId: decided.appId,
          approval: decided.approval,
          by: context.var.actor.id,
        });
      }
      if (asOwner && shared && first) {
        await approveOwnersSharedUse(store, shared.use, {
          botId: agentId,
          serverId: app,
          ownerId: context.var.actor.id,
        });
      }
      for (const ref of remove) {
        if (asOwner) {
          await store.revokeOwnerGrant(ref, agentId, by);
        } else {
          await store.revoke("mcp", ref, agentId, by);
        }
      }
      await store.recordGrantsChanged({
        app,
        agentId,
        by,
        actorUserId: context.var.actor.id,
        added: add,
        removed: remove,
        ...(parsed.data.authoring ? { authoring: parsed.data.authoring } : {}),
      });
      return context.json({ ok: true, added: add, removed: remove });
    },
  );

  routes.get("/for/:agentId", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    if (!(await canUseBot(context.var.actor, agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    return context.json(await store.listForAgent(agentId));
  });

  routes.post("/call", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      ref?: string;
      args?: Record<string, unknown>;
      agentId?: string;
    } | null;
    if (
      typeof body?.ref !== "string" ||
      !body.ref.trim() ||
      typeof body.agentId !== "string" ||
      !body.agentId.trim()
    ) {
      return context.json({ error: "A tool and a Bot are required." }, 400);
    }
    if (
      body.args !== undefined &&
      (typeof body.args !== "object" ||
        body.args === null ||
        Array.isArray(body.args) ||
        Object.getPrototypeOf(body.args) !== Object.prototype)
    ) {
      return context.json({ error: "Tool arguments must be an object." }, 400);
    }
    if (!(await canUseBot(context.var.actor, body.agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    try {
      const result = await store.callTool({
        ref: body.ref,
        args: body.args ?? {},
        botId: body.agentId,
        actorId: context.var.actor.id,
        initiator: PERSON_INITIATOR,
      });
      return context.json(result);
    } catch (error) {
      if (error instanceof PluginRefusedError) {
        return context.json({ error: error.message, rule: error.rule }, 403);
      }
      if (error instanceof CatalogueEntryUnknownError) {
        return context.json({ error: error.message }, 404);
      }
      if (isDeploymentFault(error)) {
        return context.json(
          {
            error:
              "That tool isn't set up correctly. Ask an admin to check the server it belongs to.",
          },
          500,
        );
      }
      return context.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "The server did not answer.",
          failed: true,
        },
        502,
      );
    }
  });
}
