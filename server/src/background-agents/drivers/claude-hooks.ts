import {
  asString,
  inferPermissionToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent } from "./types";

export const CLAUDE_STOP_HOOK_MAX_ACTIVE = 3;
const MAX_STOP_HOOK_TRACKED_SESSIONS = 1_000;

interface ClaudeHttpHookHandler {
  type: "http";
  url: string;
  headers: Record<string, string>;
  allowedEnvVars: string[];
  timeout: number;
}

interface ClaudeHttpHookMatcher {
  matcher: string;
  hooks: ClaudeHttpHookHandler[];
}

export interface ClaudeHttpHookSettings {
  allowedHttpHookUrls: string[];
  hooks: {
    Stop: ClaudeHttpHookMatcher[];
    SubagentStop: ClaudeHttpHookMatcher[];
    Notification: ClaudeHttpHookMatcher[];
    PermissionRequest: ClaudeHttpHookMatcher[];
  };
}

/**
 * Builds the ephemeral `--settings` payload for Claude Code HTTP push hooks.
 * Hook event paths match `POST /hooks/claude/:sessionId/:event` (PascalCase).
 */
export function buildClaudeHookSettings(
  claudeHookBaseUrl: string,
): ClaudeHttpHookSettings {
  const baseUrl = claudeHookBaseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer \${SUPABOTS_HOOK_TOKEN}`,
    "X-Supabots-Run-Assertion": `\${SUPABOTS_RUN_ASSERTION}`,
  };
  const allowedEnvVars = ["SUPABOTS_HOOK_TOKEN", "SUPABOTS_RUN_ASSERTION"];

  return {
    allowedHttpHookUrls: [`${baseUrl}/*`],
    hooks: {
      Stop: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/Stop`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      SubagentStop: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/SubagentStop`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      Notification: [
        {
          matcher: "permission_prompt|idle_prompt",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/Notification`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      PermissionRequest: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/PermissionRequest`,
              headers,
              allowedEnvVars,
              timeout: 120,
            },
          ],
        },
      ],
    },
  };
}

function setBoundedStopHookCount(
  counts: Map<string, number>,
  sessionId: string,
  count: number,
): void {
  if (!counts.has(sessionId) && counts.size >= MAX_STOP_HOOK_TRACKED_SESSIONS) {
    const oldest = counts.keys().next().value;
    if (oldest !== undefined) {
      counts.delete(oldest);
    }
  }
  counts.set(sessionId, count);
}

/**
 * Normalizes inbound Claude Code HTTP push hook payloads (`Stop`, `SubagentStop`,
 * `Notification`, `PermissionRequest`) into `BgAgentEvent` records while enforcing
 * the bounded `stop_hook_active` cap.
 */
export function ingestClaudeHookWebhook(
  rawBody: string,
  headers: Record<string, string>,
  stopHookActiveCounts: Map<string, number>,
): BgAgentEvent[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch (err) {
    throw new Error(
      `Invalid Claude hook JSON payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error("Claude hook payload must be a JSON object");
  }

  const ts = Date.now();
  let headerEvent: string | undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "x-claude-hook-event") {
      headerEvent = value;
      break;
    }
  }
  const eventName = asString(parsed.hook_event_name) ?? headerEvent ?? "";
  const sessionId = asString(parsed.session_id) ?? "default";

  switch (eventName) {
    case "Stop": {
      const lastMessage = asString(parsed.last_assistant_message);
      const rawActive = parsed.stop_hook_active;
      let activeCount: number;
      if (typeof rawActive === "number" && Number.isFinite(rawActive)) {
        activeCount = Math.max(0, Math.floor(rawActive));
        setBoundedStopHookCount(stopHookActiveCounts, sessionId, activeCount);
      } else if (rawActive === true) {
        activeCount = (stopHookActiveCounts.get(sessionId) ?? 0) + 1;
        setBoundedStopHookCount(stopHookActiveCounts, sessionId, activeCount);
      } else {
        activeCount = 0;
        stopHookActiveCounts.delete(sessionId);
      }

      const capExceeded = activeCount > CLAUDE_STOP_HOOK_MAX_ACTIVE;
      if (capExceeded) {
        return [
          {
            type: "status",
            status: "completed",
            label: `stop_hook_active cap (${CLAUDE_STOP_HOOK_MAX_ACTIVE}) exceeded`,
            ts,
          },
          {
            type: "run.terminal",
            outcome: "completed",
            ...(lastMessage ? { summary: lastMessage } : {}),
            structuredOutput: {
              hookEventName: "Stop",
              stopHookActive: true,
              stopHookActiveCount: activeCount,
              stopHookCapExceeded: true,
              allowSteerBlock: false,
            },
            ts,
          },
        ];
      }

      return [
        {
          type: "status",
          status: "completed",
          ...(activeCount > 0
            ? {
                label: `stop_hook_active (${activeCount}/${CLAUDE_STOP_HOOK_MAX_ACTIVE})`,
              }
            : {}),
          ts,
        },
        {
          type: "run.terminal",
          outcome: "completed",
          ...(lastMessage ? { summary: lastMessage } : {}),
          structuredOutput: {
            hookEventName: "Stop",
            stopHookActive: activeCount > 0,
            stopHookActiveCount: activeCount,
            stopHookCapExceeded: false,
            allowSteerBlock: true,
          },
          ts,
        },
      ];
    }

    case "SubagentStop": {
      const lastMessage = asString(parsed.last_assistant_message);
      const callId =
        asString(parsed.agent_id) ??
        asString(parsed.subagent_id) ??
        `subagent_${ts}`;
      return [
        {
          type: "tool.activity",
          callId,
          name: asString(parsed.agent_name) ?? "subagent",
          kind: "subagent",
          phase: "completed",
          ...(lastMessage ? { output: lastMessage } : {}),
          ts,
        },
      ];
    }

    case "Notification": {
      const notificationType = asString(parsed.notification_type) ?? "";
      const message =
        asString(parsed.message) ?? asString(parsed.title) ?? notificationType;

      if (notificationType === "permission_prompt") {
        return [
          {
            type: "status",
            status: "waiting_permission",
            ...(message ? { label: message } : {}),
            ts,
          },
        ];
      }
      if (
        notificationType === "idle_prompt" ||
        notificationType === "elicitation_dialog"
      ) {
        const requestId =
          asString(parsed.notification_id) ?? `notify_${sessionId}_${ts}`;
        return [
          {
            type: "status",
            status: "waiting_input",
            ...(message ? { label: message } : {}),
            ts,
          },
          {
            type: "input.requested",
            requestId,
            prompt: message || "Claude Code is waiting for input",
            inputKind: "question",
            ts,
          },
        ];
      }
      return [
        {
          type: "status",
          status: "running",
          ...(message ? { label: message } : {}),
          ts,
        },
      ];
    }

    case "PermissionRequest": {
      const toolName = asString(parsed.tool_name) ?? "unknown";
      const toolInput = isRecord(parsed.tool_input)
        ? parsed.tool_input
        : isRecord(parsed.input)
          ? parsed.input
          : undefined;
      const requestId =
        asString(parsed.tool_use_id) ??
        asString(parsed.request_id) ??
        `perm_${sessionId}_${ts}`;
      const command = asString(toolInput?.command);
      const filePath =
        asString(toolInput?.file_path) ?? asString(toolInput?.path);

      return [
        {
          type: "status",
          status: "waiting_permission",
          label: `Approve ${toolName}`,
          ts,
        },
        {
          type: "permission.requested",
          requestId,
          toolName,
          kind: inferPermissionToolKind(toolName),
          title:
            asString(parsed.decision_reason) ??
            (command ? `${toolName}: ${command}` : `Allow ${toolName}`),
          ...(command ? { command } : {}),
          ...(filePath ? { filePath } : {}),
          ...(toolInput ? { rawInput: toolInput } : {}),
          options: [
            { id: "allow", label: "Allow once", kind: "allow_once" },
            {
              id: "allow_always",
              label: "Allow always",
              kind: "allow_always",
            },
            { id: "deny", label: "Deny", kind: "deny" },
          ],
          ts,
        },
      ];
    }

    default:
      return [];
  }
}
