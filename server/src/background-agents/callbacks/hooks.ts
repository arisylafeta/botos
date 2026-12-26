import { eq, sql } from "drizzle-orm";
import { backgroundAgentRuns, backgroundAgentSessions } from "../../db/schema";
import { verifySessionAuth } from "./auth";
import {
  auditCallbackReceived,
  authErrorResponse,
  type CallbackHttpResult,
  type CallbackIngressContext,
  isRecord,
  MAX_CLAUDE_STOP_HOOK_ACTIVE,
  sha256Hex,
} from "./types";

function normalizeClaudeHookEvent(
  raw: string,
): "Stop" | "SubagentStop" | "Notification" | "PermissionRequest" | null {
  switch (
    raw
      .trim()
      .toLowerCase()
      .replace(/[-_\s]/g, "")
  ) {
    case "stop":
      return "Stop";
    case "subagentstop":
      return "SubagentStop";
    case "notification":
      return "Notification";
    case "permissionrequest":
      return "PermissionRequest";
    default:
      return null;
  }
}

/**
 * Handles Claude Code `--settings` HTTP push hooks:
 * `POST /api/background-agents/hooks/claude/:sessionId/:event`
 * Supports `Stop` (`stop_hook_active <= 3` steer-block), `SubagentStop`, `Notification`, `PermissionRequest`.
 */
export async function handleClaudeHook(
  ctx: CallbackIngressContext,
  input: {
    sessionId: string;
    eventName: string;
    rawBody: string;
    headers: Headers;
  },
): Promise<CallbackHttpResult> {
  const { runtime } = ctx;
  const auth = await verifySessionAuth(ctx, {
    sessionId: input.sessionId,
    rawBody: input.rawBody,
    headers: input.headers,
    channel: "claude_hook",
    requirePerRunNonceOnly: true,
  });
  if (!auth.ok) return authErrorResponse(auth);

  let payload: Record<string, unknown> = {};
  if (input.rawBody.trim()) {
    try {
      const parsed: unknown = JSON.parse(input.rawBody);
      if (isRecord(parsed)) payload = parsed;
    } catch {
      return {
        status: 400,
        body: { error: "Hook body must be valid JSON." },
      };
    }
  }

  await auditCallbackReceived(ctx, {
    targetType: "background_agent_session",
    targetId: auth.session.id,
    actorUserId: auth.session.ownerUserId,
    initiator: auth.assertion.initiator,
    payload: {
      channel: "claude_hook",
      event: input.eventName,
      runId: auth.run.id,
    },
  });

  const appendHookProgress = (hook: string, contentText: string) =>
    runtime.appendMessage({
      sessionId: auth.session.id,
      runId: auth.run.id,
      direction: "system",
      kind: "progress",
      externalEventId: auth.dedupKey,
      contentText,
      payload: { hook, ...payload },
      ownerUserId: auth.session.ownerUserId,
    });

  const ts = runtime.now().getTime();
  switch (normalizeClaudeHookEvent(input.eventName)) {
    case "Stop": {
      const rawActive = payload.stop_hook_active;
      const activeCount =
        typeof rawActive === "number" && Number.isFinite(rawActive)
          ? rawActive
          : rawActive === true
            ? 1
            : 0;
      const rawBlocks = auth.session.metadata?.claudeStopBlocksByRun;
      const existingByRun: Record<string, unknown> = isRecord(rawBlocks)
        ? rawBlocks
        : {};
      const effectiveCount = Math.max(
        activeCount,
        Number(existingByRun[auth.run.id] ?? 0),
      );

      // Enforce `stop_hook_active <= 3` scoped per-run so Run 2 isn't pre-capped by Run 1.
      if (effectiveCount < MAX_CLAUDE_STOP_HOOK_ACTIVE) {
        const pendingSteer = await runtime.findStalePendingSteers(
          auth.session.id,
        );
        if (pendingSteer) {
          await runtime.markSteerConsumedByHook(pendingSteer.id);
          await runtime.database
            .update(backgroundAgentRuns)
            .set({ heartbeatAt: runtime.now(), updatedAt: runtime.now() })
            .where(eq(backgroundAgentRuns.id, auth.run.id));
          const nextByRun = {
            ...existingByRun,
            [auth.run.id]: effectiveCount + 1,
          };
          await runtime.database
            .update(backgroundAgentSessions)
            .set({
              metadata: sql`${backgroundAgentSessions.metadata} || ${JSON.stringify({ claudeStopBlocksByRun: nextByRun })}::jsonb`,
              updatedAt: runtime.now(),
            })
            .where(eq(backgroundAgentSessions.id, auth.session.id));

          return {
            status: 200,
            body: { decision: "block", reason: pendingSteer.contentText },
          };
        }
      }

      const summary =
        typeof payload.last_assistant_message === "string"
          ? payload.last_assistant_message
          : typeof payload.summary === "string"
            ? payload.summary
            : undefined;

      const outcome = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: `claude-stop:${auth.run.id}`,
        event: {
          type: "run.terminal",
          outcome: "completed",
          ...(summary ? { summary } : {}),
          ts,
        },
      });

      return {
        status: 200,
        body: {
          ok: true,
          decision: "approve",
          latched: outcome.latched ?? false,
        },
      };
    }

    case "SubagentStop": {
      const summary =
        typeof payload.summary === "string"
          ? payload.summary
          : typeof payload.subagent_id === "string"
            ? `Subagent ${payload.subagent_id} finished.`
            : "Subagent finished.";
      await appendHookProgress("SubagentStop", summary);
      return { status: 200, body: { ok: true } };
    }

    case "Notification": {
      const message =
        typeof payload.message === "string"
          ? payload.message
          : typeof payload.title === "string"
            ? payload.title
            : "Claude Code notification";
      await appendHookProgress("Notification", message);
      runtime.streamBus.publishProgressDebounced(auth.session.ownerUserId, {
        type: "progress",
        sessionId: auth.session.id,
        runId: auth.run.id,
        summary: message.slice(0, 400),
        ts: runtime.now().toISOString(),
      });
      return { status: 200, body: { ok: true } };
    }

    case "PermissionRequest": {
      const toolName =
        typeof payload.tool_name === "string" ? payload.tool_name : "tool";
      const toolInput = isRecord(payload.tool_input) ? payload.tool_input : {};
      const command =
        typeof toolInput.command === "string" ? toolInput.command : undefined;
      const filePath =
        typeof toolInput.file_path === "string"
          ? toolInput.file_path
          : typeof toolInput.path === "string"
            ? toolInput.path
            : undefined;
      const requestId =
        typeof payload.tool_use_id === "string" && payload.tool_use_id
          ? payload.tool_use_id
          : `claude-perm-${sha256Hex(input.rawBody).slice(0, 12)}`;
      const kind = command
        ? "command"
        : filePath
          ? "edit"
          : toolName.toLowerCase().includes("mcp")
            ? "mcp"
            : "other";

      const result = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: `claude-perm:${auth.run.id}:${requestId}`,
        event: {
          type: "permission.requested",
          requestId,
          toolName,
          kind,
          title: `${toolName}${command ? `: ${command.slice(0, 80)}` : filePath ? `: ${filePath}` : ""}`,
          ...(command ? { command } : {}),
          ...(filePath ? { filePath } : {}),
          rawInput: toolInput,
          options: [
            { id: "allow", label: "Allow once", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "deny" },
          ],
          ts,
        },
      });

      const behavior = result.permissionVerdict?.tier === 0 ? "allow" : "ask";
      return {
        status: 200,
        body: {
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: {
              behavior,
              ...(result.permissionVerdict
                ? { message: result.permissionVerdict.reason }
                : {}),
            },
          },
        },
      };
    }

    default:
      return {
        status: 400,
        body: {
          error: `Unsupported Claude hook event "${input.eventName}".`,
        },
      };
  }
}
