import type { ContentPart, Message, Tool } from "@ag-ui/client";
import { attachmentUrl, mediaTypeOf } from "@openbot/shared/attachments";
import { REQUEST_APP_CONNECT_TOOL } from "@openbot/shared/connect-prompt";
import type { AppAccess, Unavailable } from "../plugins/app-access";
import type { AppInspection } from "../plugins/plugin-store/app-access";
import type {
  ChannelMessageFilePart,
  ChannelMessagePart,
  ChannelMessageRecord,
  ChannelMessageToolPart,
} from "./types";

const ATTACHMENT_URL_PREFIX = attachmentUrl("");

/**
 * Extracts unique attachment IDs referenced by AI SDK `file` parts whose URL starts with
 * `/api/attachments/`. Preserves part order and safely skips non-object or non-attachment parts.
 */
export function attachmentIdsFromParts(
  parts: readonly ChannelMessagePart[],
): string[] {
  const ids = new Set<string>();
  for (const part of parts) {
    if (
      part &&
      typeof part === "object" &&
      part.type === "file" &&
      typeof part.url === "string" &&
      part.url.startsWith(ATTACHMENT_URL_PREFIX)
    ) {
      const id = part.url.slice(ATTACHMENT_URL_PREFIX.length);
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Pause-tool definitions handed to Pi in `runInput.tools` without a server-side `execute` handler.
 * When the model calls one of these, Pi emits `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`
 * and stops the turn; `runChannelTurn` marks `channel_runs.status = 'waiting_input'` so the browser
 * can render an interactive card that survives reload and resumes via `submitToolOutputCas`.
 */
export const CHAT_PAUSE_TOOL_DEFS: readonly Tool[] = [
  {
    name: "askApproval",
    description:
      "Ask the person to approve or decline an action before proceeding, and pause until they answer.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short question or heading." },
        summary: {
          type: "string",
          description: "Context the person needs to decide (markdown allowed).",
        },
        command: {
          type: "string",
          description: "Optional exact command or payload to review.",
        },
        details: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string" },
            },
            required: ["label", "value"],
          },
        },
        approveLabel: { type: "string" },
        rejectLabel: { type: "string" },
      },
      required: ["title", "summary"],
    },
  },
  {
    name: "askChoice",
    description:
      "Ask the person to choose one option from a short list, and pause until they answer.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The question being asked." },
        summary: {
          type: "string",
          description: "Any context the person needs to choose.",
        },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              description: { type: "string" },
            },
            required: ["id", "label"],
          },
        },
      },
      required: ["title", "options"],
    },
  },
  {
    name: "askForm",
    description:
      "Ask the person to fill out a short structured form, and pause until they submit it.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        submitLabel: { type: "string" },
        fields: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              label: { type: "string" },
              type: {
                type: "string",
                enum: ["text", "textarea", "number", "select", "checkbox"],
              },
              placeholder: { type: "string" },
              required: { type: "boolean" },
              options: { type: "array", items: { type: "string" } },
            },
            required: ["name", "label", "type"],
          },
        },
      },
      required: ["title", "fields"],
    },
  },
  {
    name: "computer_request_secret",
    description:
      "Ask the person to enter a secret privately outside the transcript so you never see its value.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Logical secret reference name." },
        reason: {
          type: "string",
          description: "Why the secret is needed right now.",
        },
        field: {
          type: "string",
          description: "Optional input field label.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "computer_request_help",
    description:
      "Ask the person to take over the computer briefly (e.g. for a CAPTCHA or 2FA step) and confirm when done.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string" },
        url: { type: "string" },
      },
      required: ["reason"],
    },
  },
  {
    name: "computer_request_sign_in",
    description:
      "Ask the person to sign in privately to a website so credentials never appear in chat.",
    parameters: {
      type: "object",
      properties: {
        site: { type: "string" },
        reason: { type: "string" },
      },
      required: ["site"],
    },
  },
  {
    name: "vault_request_secret",
    description:
      "Ask the person to privately enter a secret or API key into their encrypted Vault. Pauses until they save or cancel. You will NEVER see the secret value — only whether it was saved and its credentialId. Never ask for secrets or API keys in plain chat or via askForm.",
    parameters: {
      type: "object",
      properties: {
        keyName: {
          type: "string",
          description:
            'Logical Vault key name, e.g. "RESEND_API_KEY", "STRIPE_API_KEY", "TINYFISH_API_KEY".',
        },
        label: {
          type: "string",
          description: 'Optional human-friendly title, e.g. "Resend API Key".',
        },
        provider: {
          type: "string",
          description:
            'Optional service/provider name, e.g. "resend", "stripe", "custom".',
        },
        description: {
          type: "string",
          description: "Optional reason why the Bot needs this key.",
        },
      },
      required: ["keyName"],
    },
  },
  {
    name: "request_app_connect",
    description:
      "Show an in-chat card asking the person to connect, turn on, grant, or request access to a work app and pause the conversation until they finish, request access, or cancel. Call this tool ALONE (never batched with other tool calls in the same step, at most once per turn) and only in direct chat.",
    parameters: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description:
            'The app id, slug, or display name (e.g. "composio-github", "github", "Notion", "Gmail").',
        },
        reason: {
          type: "string",
          description:
            "Short plain-language reason why this app is needed right now.",
        },
      },
      required: ["app", "reason"],
    },
  },
];

export { REQUEST_APP_CONNECT_TOOL };

export type RequestAppConnectOutput =
  | { status: "connected"; app: string; serverId: string }
  | { status: "requested"; app: string }
  | { status: "cancelled"; app: string }
  | { status: "unknown_app"; app: string }
  | { status: "unavailable"; app: string; reason: string };

export type InspectAppForConnect = (input: {
  userId: string;
  agentId: string;
  app: string;
}) => Promise<AppInspection | null>;

function unavailableReasonMessage(
  access: Pick<AppAccess, "state" | "unavailable" | "displayName">,
): string {
  const unavailableMessages: Record<Unavailable, string> = {
    absent: `${access.displayName} is not turned on yet.`,
    composio_unconfigured: "App directory broker is not configured.",
    scheme_unreadable: `${access.displayName} uses an unsupported authentication scheme.`,
    oauth_client_missing: `${access.displayName} does not have an OAuth client configured yet.`,
    token_missing: `${access.displayName} does not have a deployment token configured yet.`,
  };
  if (access.unavailable) {
    return unavailableMessages[access.unavailable];
  }
  switch (access.state) {
    case "not_connected":
      return `${access.displayName} is not connected yet.`;
    case "reconnect":
      return `${access.displayName} needs to be reconnected.`;
    case "not_granted":
    case "owner_grantable":
      return `${access.displayName} has not been granted to this Bot yet.`;
    case "shared_not_connected":
      return `${access.displayName}'s shared account is not connected yet.`;
    case "shared_not_approved":
      return `${access.displayName}'s shared account is not approved for this Bot yet.`;
    case "disabled":
      return `${access.displayName} is currently disabled.`;
    case "ready":
      return `${access.displayName} is ready.`;
  }
}

/**
 * Server-authoritative verification for `request_app_connect` tool outputs.
 * Never trusts client-supplied `{ connected: true }` or `{ status: "connected" }`:
 * always recomputes app readiness via `inspectApp(actorUserId, agentId, app)` and writes
 * one of the 5 explicit terminal outputs so a run can never stall in `waiting_input`.
 */
export async function verifyRequestAppConnectOutput(input: {
  rawOutput: unknown;
  toolInput?: unknown;
  actorUserId: string;
  agentId: string;
  inspectApp?: InspectAppForConnect;
}): Promise<RequestAppConnectOutput> {
  const inputRecord = isPlainRecord(input.toolInput)
    ? input.toolInput
    : undefined;
  const outputRecord = isPlainRecord(input.rawOutput)
    ? input.rawOutput
    : undefined;

  const app =
    typeof inputRecord?.app === "string" && inputRecord.app.trim()
      ? inputRecord.app.trim()
      : typeof outputRecord?.app === "string" && outputRecord.app.trim()
        ? outputRecord.app.trim()
        : "";

  const intent =
    typeof outputRecord?.intent === "string"
      ? outputRecord.intent.trim().toLowerCase()
      : undefined;

  if (intent === "cancelled" || outputRecord?.cancelled === true) {
    return { status: "cancelled", app };
  }

  if (!app) {
    return { status: "unknown_app", app: "" };
  }

  if (!input.inspectApp) {
    return {
      status: "unavailable",
      app,
      reason: "App status verification is unavailable on this deployment.",
    };
  }

  let inspected: AppInspection | null;
  try {
    inspected = await input.inspectApp({
      userId: input.actorUserId,
      agentId: input.agentId,
      app,
    });
  } catch {
    return {
      status: "unavailable",
      app,
      reason: "Could not verify app status right now.",
    };
  }

  if (!inspected) {
    return { status: "unknown_app", app };
  }

  if (inspected.access.state === "ready") {
    return {
      status: "connected",
      app,
      serverId: inspected.access.key,
    };
  }

  if (intent === "requested" && inspected.access.request !== null) {
    return { status: "requested", app };
  }

  return {
    status: "unavailable",
    app,
    reason: unavailableReasonMessage(inspected.access),
  };
}

export const VAULT_REQUEST_SECRET_TOOL = "vault_request_secret";
export const VAULT_SECRET_SAVED_NOTE =
  "Saved securely in Vault. You were not given the secret value and must never ask for it in plain text.";

export type SanitizedVaultSecretToolOutput = {
  saved: boolean;
  keyName: string;
  credentialId?: string;
  cancelled?: boolean;
  note?: string;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Strictly allowlists `vault_request_secret` tool outputs so raw secrets (`value`, `secret`,
 * `token`, `password`, or arbitrary text) can never enter `channel_messages.parts` or LLM history.
 * Returns `null` when `rawOutput` is not a plain object (e.g. a raw string secret).
 */
export function sanitizeVaultSecretToolOutput(
  rawOutput: unknown,
  toolInput?: unknown,
): SanitizedVaultSecretToolOutput | null {
  if (!isPlainRecord(rawOutput)) return null;
  const inputRecord = isPlainRecord(toolInput) ? toolInput : undefined;
  const rawKeyName =
    typeof inputRecord?.keyName === "string" && inputRecord.keyName.trim()
      ? inputRecord.keyName.trim()
      : typeof rawOutput.keyName === "string" && rawOutput.keyName.trim()
        ? rawOutput.keyName.trim()
        : "";
  const saved = rawOutput.saved === true;
  const credentialId =
    typeof rawOutput.credentialId === "string" && rawOutput.credentialId.trim()
      ? rawOutput.credentialId.trim()
      : undefined;
  if (saved) {
    return {
      saved: true,
      keyName: rawKeyName,
      ...(credentialId ? { credentialId } : {}),
      note: VAULT_SECRET_SAVED_NOTE,
    };
  }
  if (rawOutput.cancelled === true) {
    return {
      saved: false,
      cancelled: true,
      keyName: rawKeyName,
    };
  }
  return {
    saved: false,
    keyName: rawKeyName,
  };
}

function serializeToolOutput(output: unknown): string {
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output ?? null);
  } catch {
    return String(output);
  }
}

function serializeToolArgs(input: unknown): string {
  try {
    return JSON.stringify(input ?? {});
  } catch {
    return "{}";
  }
}

/**
 * Converts persisted `channel_messages` rows into AG-UI `Message[]` including assistant `toolCalls`
 * and `tool` result messages so resumed `approval_resume` turns deliver the user's answer to Pi.
 */
export function toAgUiMessages(
  messages: readonly ChannelMessageRecord[],
): Message[] {
  const out: Message[] = [];
  for (const msg of messages) {
    const text = msg.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .filter(Boolean)
      .join("\n");

    if (msg.role === "assistant") {
      const toolParts = msg.parts.filter(
        (part): part is ChannelMessageToolPart =>
          part.type.startsWith("tool-") && "toolCallId" in part,
      );
      if (toolParts.length === 0) {
        if (text) out.push({ id: msg.id, role: "assistant", content: text });
        continue;
      }

      out.push({
        id: msg.id,
        role: "assistant",
        content: text,
        toolCalls: toolParts.map((part) => ({
          id: part.toolCallId,
          type: "function" as const,
          function: {
            name: part.type.slice("tool-".length),
            arguments: serializeToolArgs(part.input),
          },
        })),
      });

      for (const part of toolParts) {
        if (
          part.state === "output-available" ||
          part.state === "output-error" ||
          part.state === "output-denied"
        ) {
          const toolName = part.type.slice("tool-".length);
          const safeOutput =
            part.state === "output-available" &&
            toolName === VAULT_REQUEST_SECRET_TOOL
              ? (sanitizeVaultSecretToolOutput(part.output, part.input) ?? {
                  saved: false,
                  cancelled: true,
                  keyName:
                    isPlainRecord(part.input) &&
                    typeof part.input.keyName === "string"
                      ? part.input.keyName.trim()
                      : "",
                })
              : part.output;
          const content =
            part.state === "output-available"
              ? serializeToolOutput(safeOutput)
              : part.state === "output-error"
                ? `Error: ${part.errorText ?? "Tool call failed."}`
                : "Denied by user.";
          out.push({
            id: `${msg.id}:${part.toolCallId}:result`,
            role: "tool",
            toolCallId: part.toolCallId,
            content,
          });
        }
      }
      continue;
    }

    if (msg.role === "user") {
      const fileParts = msg.parts.filter(
        (part): part is ChannelMessageFilePart =>
          part.type === "file" &&
          typeof part.url === "string" &&
          part.url.length > 0,
      );
      if (fileParts.length === 0) {
        if (text) out.push({ id: msg.id, role: "user", content: text });
        continue;
      }

      const content: ContentPart[] = [];
      if (text) {
        content.push({ type: "text", text });
      }
      for (const part of fileParts) {
        const mediaType = mediaTypeOf(part.mediaType ?? "");
        const isImage = mediaType.startsWith("image/");
        const attachmentId = part.url.startsWith(ATTACHMENT_URL_PREFIX)
          ? part.url.slice(ATTACHMENT_URL_PREFIX.length)
          : undefined;
        const metadata = {
          ...(attachmentId ? { attachmentId } : {}),
          ...(part.filename ? { filename: part.filename } : {}),
        };
        content.push({
          type: isImage ? "image" : "document",
          source: {
            type: "url",
            value: part.url,
            ...(mediaType ? { mimeType: mediaType } : {}),
          },
          ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        });
      }
      out.push({ id: msg.id, role: "user", content });
      continue;
    }

    if (text) {
      out.push({ id: msg.id, role: msg.role, content: text });
    }
  }
  return out;
}

export type ThreadMessage = {
  id: string;
  role: string;
  content?: unknown;
  toolCalls?: { id: string; name: string; args: string }[];
  toolCallId?: string;
};

/**
 * Converts persisted `channel_messages` rows into the `{ messages }` thread-history shape used by
 * approval verification (`savedToolCall`), channel auto-titling, and delivery history.
 */
export function toThreadMessages(messages: readonly ChannelMessageRecord[]): {
  messages: ThreadMessage[];
} {
  return {
    messages: toAgUiMessages(messages).map((msg) => {
      const toolCalls =
        "toolCalls" in msg && Array.isArray(msg.toolCalls)
          ? msg.toolCalls.map((call) => ({
              id: call.id,
              name: call.function.name,
              args: call.function.arguments,
            }))
          : undefined;
      return {
        id: msg.id,
        role: msg.role,
        ...("content" in msg && msg.content !== undefined
          ? { content: msg.content }
          : {}),
        ...(toolCalls ? { toolCalls } : {}),
        ...(msg.role === "tool" ? { toolCallId: msg.toolCallId } : {}),
      };
    }),
  };
}
