import {
  OPEN_SESSION_STATUSES,
  SessionStatusSchema,
} from "@openbot/shared/background-agents";
import type { z } from "zod";
import { BgAgentNotFoundError, BgAgentValidationError } from "../errors";
import { readJsonBody, SessionActionSchema } from "../runtime/route-helpers";
import {
  type BgRouteApp,
  type BgRouteContext,
  parseBodyOrThrow,
  withRouteErrors,
} from "./shared";

const OPEN_STATUS_SET = new Set<string>(OPEN_SESSION_STATUSES);

/** Registers SSE stream routes and session query/action endpoints. */
export function registerSessionRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  const { deps, limitBody, handleSseStream } = ctx;

  app.get("/events", deps.requireUser, handleSseStream);
  app.get("/stream", deps.requireUser, handleSseStream);

  app.get(
    "/sessions",
    deps.requireUser,
    withRouteErrors(async (context) => {
      if (!deps.runtime) {
        return context.json({
          sessions: [],
          counts: { needsDecision: 0, running: 0, completed: 0, total: 0 },
        });
      }
      const statusRaw = context.req.query("status");
      let status: z.infer<typeof SessionStatusSchema> | undefined;
      if (statusRaw) {
        const parsedStatus = SessionStatusSchema.safeParse(statusRaw);
        if (!parsedStatus.success) {
          throw new BgAgentValidationError(`Invalid status "${statusRaw}".`);
        }
        status = parsedStatus.data;
      }
      const limitRaw = context.req.query("limit");
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
      const sessions = await deps.runtime.listSessions(context.var.actor, {
        botId: context.req.query("botId") || undefined,
        backgroundAgentId: context.req.query("backgroundAgentId") || undefined,
        threadId: context.req.query("threadId") || undefined,
        status,
        openOnly: context.req.query("openOnly") === "true",
        limit: Number.isFinite(limit) ? limit : undefined,
      });

      let needsDecision = 0;
      let running = 0;
      let completed = 0;
      for (const s of sessions) {
        const needs =
          Boolean(s.pendingDecision) ||
          s.status === "waiting_permission" ||
          s.status === "waiting_human" ||
          s.runStatus === "waiting_permission" ||
          s.runStatus === "waiting_input";
        if (needs) needsDecision += 1;
        else if (OPEN_STATUS_SET.has(s.status)) running += 1;
        else completed += 1;
      }
      return context.json({
        sessions,
        counts: { needsDecision, running, completed, total: sessions.length },
      });
    }),
  );

  app.get(
    "/sessions/:sessionId",
    deps.requireUser,
    withRouteErrors(async (context) => {
      if (!deps.runtime) {
        throw new BgAgentNotFoundError("Background agent session not found.");
      }
      const tailRaw = context.req.query("tail");
      const tailMessages = tailRaw ? Number.parseInt(tailRaw, 10) : undefined;
      return context.json(
        await deps.runtime.getSessionDetail(
          context.var.actor,
          context.req.param("sessionId"),
          {
            tailMessages: Number.isFinite(tailMessages)
              ? tailMessages
              : undefined,
          },
        ),
      );
    }),
  );

  app.post(
    "/sessions/:sessionId/action",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const runtime = deps.runtime;
      if (!runtime) {
        throw new BgAgentNotFoundError("Background agent session not found.");
      }
      const sessionId = context.req.param("sessionId");
      const data = parseBodyOrThrow(
        SessionActionSchema,
        await readJsonBody(context),
        "Invalid session action.",
      );
      const actor = context.var.actor;

      const resolvePermissionAction = async (
        decision:
          | "allow_once"
          | "allow_session"
          | "allow_always"
          | "deny"
          | "cancel",
        reqId: string | undefined,
        optionId: string | undefined,
        note: string | undefined,
        missingMessage?: string,
      ) => {
        const requestId =
          reqId ??
          (await runtime.getSessionDetail(actor, sessionId)).session
            .pendingPermissionId ??
          undefined;
        if (!requestId) {
          throw new BgAgentValidationError(
            missingMessage ?? "Permission reply requires a requestId.",
          );
        }
        const result = await runtime.resolvePermission({
          actor,
          sessionId,
          requestId,
          reply: {
            decision,
            ...(optionId ? { optionId } : {}),
            ...(note ? { note } : {}),
          },
          fromHuman: true,
        });
        return context.json({ ok: true, ...result });
      };

      switch (data.action) {
        case "steer":
          return context.json({
            ok: true,
            ...(await runtime.steerSession({
              actor,
              sessionId,
              instruction: data.text,
              mode: data.mode,
              fromHuman: true,
            })),
          });
        case "cancel":
          return context.json({
            ok: true,
            ...(await runtime.cancelSession({
              actor,
              sessionId,
              reason: data.reason,
              cleanupWorktree: data.cleanupWorktree,
              fromHuman: true,
            })),
          });
        case "permission":
          return resolvePermissionAction(
            data.decision,
            data.requestId,
            data.optionId,
            data.note,
          );
        case "approve":
          return resolvePermissionAction(
            data.decision,
            data.requestId,
            data.optionId,
            data.note ?? data.text,
            "Permission approval requires a requestId.",
          );
        case "deny":
          return resolvePermissionAction(
            "deny",
            data.requestId,
            data.optionId,
            data.note ?? data.text,
            "Permission denial requires a requestId.",
          );
        case "input": {
          const answer = (data.answer ?? data.text ?? "").trim();
          if (!answer) {
            throw new BgAgentValidationError(
              "Input reply requires a non-empty answer or text.",
            );
          }
          return context.json({
            ok: true,
            ...(await runtime.respondInput({
              actor,
              sessionId,
              requestId: data.requestId,
              answer,
              fromHuman: true,
            })),
          });
        }
        case "cleanup_worktree":
          return context.json({
            ok: true,
            ...(await runtime.cleanupSessionWorktree({
              actor,
              sessionId,
              force: data.force,
            })),
          });
      }
    }),
  );
}
