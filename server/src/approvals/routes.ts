import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "../auth/guards";
import type { ApprovalService } from "./service";
import {
  ACTION_KIND_POLICIES,
  ACTION_KINDS,
  APPROVAL_DECISIONS,
  ApprovalNotFoundError,
  ApprovalRefusedError,
  RULE_BEHAVIOURS,
} from "./types";

const pat = z.string().trim().min(1).max(300);
const ruleIn = z.strictObject({
  botId: pat.default("*"),
  toolRef: pat,
  effect: pat.default("*"),
  scope: pat.default("*"),
  behaviour: z.enum(RULE_BEHAVIOURS),
});
const rulePatch = z
  .strictObject({
    botId: pat,
    toolRef: pat,
    effect: pat,
    scope: pat,
    behaviour: z.enum(RULE_BEHAVIOURS),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Change at least one field.");
const host = z.enum(["ask", "allow", "never"]);
const prefIn = z.strictObject({
  enabled: z.boolean().optional(),
  autoReview: z.boolean().optional(),
  hostCommands: host.optional(),
});
const teamIn = z.strictObject({
  enforceAutoReview: z.boolean().optional(),
  customRulesEnabled: z.boolean().optional(),
  hostCommandsCap: host.optional(),
  actionKinds: z
    .partialRecord(z.enum(ACTION_KINDS), z.enum(ACTION_KIND_POLICIES))
    .optional(),
});
const respIn = z.strictObject({
  response: z.string().trim().min(1).max(6000),
  inConversation: z.boolean().optional(),
});
const decIn = z.strictObject({ decision: z.enum(APPROVAL_DECISIONS) });
type Ctx = Context<{ Variables: AppVariables }>;
const uid = (c: Ctx) => c.var.actor.id;
const pid = (c: Ctx) => c.req.param("id") ?? "";
const adm = (fn: (c: Ctx) => Promise<Response>) => async (c: Ctx) =>
  requireAdmin(c) ?? fn(c);

export function createApprovalRoutes(
  svc: ApprovalService,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const r = new Hono<{ Variables: AppVariables }>();
  r.use("*", requireUser);
  r.onError((e, c) =>
    e instanceof SyntaxError
      ? c.json({ error: "Supply a valid request." }, 400)
      : c.json(
          { error: e.message },
          e instanceof ApprovalNotFoundError
            ? 404
            : e instanceof ApprovalRefusedError || e instanceof z.ZodError
              ? 400
              : 500,
        ),
  );
  r.get("/", async (c) => c.json(await svc.inbox(uid(c))));
  r.get("/threads/:threadId", async (c) =>
    c.json({
      asksEveryStep:
        (await svc.store.asksEveryChange?.(uid(c), c.req.param("threadId"))) ===
        true,
    }),
  );
  r.post("/computer/:botId", async (c) => {
    try {
      return c.json({
        result: await svc.frontendAction(
          uid(c),
          c.req.param("botId"),
          await c.req.json(),
        ),
      });
    } catch (e) {
      if (e instanceof HeadlessToolSuspension)
        return c.json(
          { waiting: true, approvalId: e.waiting.requestId, reason: e.message },
          202,
        );
      throw e;
    }
  });
  r.patch("/preferences", async (c) => {
    const i = prefIn.parse(await c.req.json());
    if (!svc.store.policy) {
      if (i.enabled === undefined)
        throw new ApprovalRefusedError("Choose whether to ask first.");
      await svc.store.setEnabled(uid(c), i.enabled);
      return c.json({ enabled: i.enabled });
    }
    return c.json(await svc.setPreferences(uid(c), i));
  });
  r.post("/rules", async (c) =>
    c.json(
      { rule: await svc.createRule(uid(c), ruleIn.parse(await c.req.json())) },
      201,
    ),
  );
  r.patch("/rules/:id", async (c) =>
    c.json({
      rule: await svc.updateRule(
        uid(c),
        pid(c),
        rulePatch.parse(await c.req.json()),
      ),
    }),
  );
  r.delete("/rules/:id", async (c) => {
    await svc.revoke(uid(c), pid(c));
    return c.json({ revoked: true });
  });
  r.patch(
    "/team",
    adm(async (c) =>
      c.json(
        await svc.setTeamSettings(uid(c), teamIn.parse(await c.req.json())),
      ),
    ),
  );
  r.post(
    "/team/rules",
    adm(async (c) =>
      c.json(
        {
          rule: await svc.createTeamRule(
            uid(c),
            ruleIn.parse(await c.req.json()),
          ),
        },
        201,
      ),
    ),
  );
  r.patch(
    "/team/rules/:id",
    adm(async (c) =>
      c.json({
        rule: await svc.updateTeamRule(
          uid(c),
          pid(c),
          rulePatch.parse(await c.req.json()),
        ),
      }),
    ),
  );
  r.delete(
    "/team/rules/:id",
    adm(async (c) => {
      await svc.revokeTeamRule(uid(c), pid(c));
      return c.json({ revoked: true });
    }),
  );
  r.post("/questions/:id/respond", async (c) => {
    const i = respIn.parse(await c.req.json());
    return c.json(
      await svc.answerQuestion(uid(c), pid(c), i.response, {
        inConversation: i.inConversation ?? false,
      }),
    );
  });
  r.post("/questions/:id/dismiss", async (c) =>
    c.json(await svc.dismissQuestion(uid(c), pid(c))),
  );
  r.post("/:id/decision", async (c) => {
    const req = await svc.decide(
      uid(c),
      pid(c),
      decIn.parse(await c.req.json()).decision,
    );
    return c.json({ id: req.id, status: req.status });
  });
  r.delete("/conversation-grants/:id", async (c) => {
    await svc.revokeConversationGrant(uid(c), pid(c));
    return c.json({ revoked: true });
  });
  return r;
}
