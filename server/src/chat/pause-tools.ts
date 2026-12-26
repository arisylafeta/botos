import { attachmentUrl, mediaTypeOf } from "@openbot/shared/attachments";
import { REQUEST_APP_CONNECT_TOOL } from "@openbot/shared/connect-prompt";
import type {
  ChannelMessageFilePart,
  ChannelMessagePart,
  ChannelMessageRecord,
  ChannelMessageToolPart,
} from "./types";

export { CHAT_PAUSE_TOOL_DEFS, type ChatPauseToolDef } from "./pause-tool-defs";
export { REQUEST_APP_CONNECT_TOOL };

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

export type RequestAppConnectOutput =
  | { status: "connected"; app: string; serverId: string }
  | { status: "requested"; app: string }
  | { status: "cancelled"; app: string }
  | { status: "unknown_app"; app: string }
  | { status: "unavailable"; app: string; reason: string };

export type AppConnectUnavailable =
  | "absent"
  | "composio_unconfigured"
  | "scheme_unreadable"
  | "oauth_client_missing"
  | "token_missing";

export type AppConnectState =
  | "ready"
  | "not_connected"
  | "reconnect"
  | "not_granted"
  | "owner_grantable"
  | "shared_not_connected"
  | "shared_not_approved"
  | "disabled";

export interface AppConnectAccess {
  readonly key: string;
  readonly displayName: string;
  readonly state: AppConnectState;
  readonly unavailable?: AppConnectUnavailable | null;
  readonly request?: unknown;
}

export interface AppConnectInspection {
  readonly access: AppConnectAccess;
}

export type InspectAppForConnect = (input: {
  userId: string;
  agentId: string;
  app: string;
}) => Promise<AppConnectInspection | null>;

/** Dependency-injected app-connect verifier decoupling `chat/` from `plugins/`. */
export interface PauseToolVerifier {
  verifyAppConnect(
    actorId: string,
    args: {
      readonly agentId: string;
      readonly app: string;
      readonly rawOutput: unknown;
    },
  ): Promise<{
    verified: boolean;
    serverId?: string;
    status?: "requested" | "unknown_app" | "unavailable";
    reason?: string;
  }>;
}

function unavailableReasonMessage(
  access: Pick<AppConnectAccess, "state" | "unavailable" | "displayName">,
): string {
  const unavailableMessages: Record<AppConnectUnavailable, string> = {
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
 * Never trusts client-supplied `{ connected: true }` or `{ status: "connected" }`.
 */
export async function verifyRequestAppConnectOutput(input: {
  rawOutput: unknown;
  toolInput?: unknown;
  actorUserId: string;
  agentId: string;
  inspectApp?: InspectAppForConnect;
  verifier?: PauseToolVerifier;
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
  if (!input.inspectApp && input.verifier) {
    try {
      const checked = await input.verifier.verifyAppConnect(input.actorUserId, {
        agentId: input.agentId,
        app,
        rawOutput: input.rawOutput,
      });
      if (checked.verified && checked.serverId) {
        return { status: "connected", app, serverId: checked.serverId };
      }
      if (checked.status === "requested") return { status: "requested", app };
      if (checked.status === "unknown_app")
        return { status: "unknown_app", app };
      return {
        status: "unavailable",
        app,
        reason: checked.reason ?? `${app} is not connected yet.`,
      };
    } catch {
      return {
        status: "unavailable",
        app,
        reason: "Could not verify app status right now.",
      };
    }
  }
  if (!input.inspectApp) {
    return {
      status: "unavailable",
      app,
      reason: "App status verification is unavailable on this deployment.",
    };
  }

  let inspected: AppConnectInspection | null;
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
 * Strictly allowlists `vault_request_secret` tool outputs so raw secrets can never enter
 * `channel_messages.parts` or LLM history.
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
    return { saved: false, cancelled: true, keyName: rawKeyName };
  }
  return { saved: false, keyName: rawKeyName };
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

export type ChatContentPart =
  | { type: "text"; text: string }
  | {
      type: "image" | "document";
      source: { type: "url"; value: string; mimeType?: string };
      metadata?: Record<string, unknown>;
    };

export type ChatAgUiMessage =
  | {
      id: string;
      role: "assistant";
      content: string;
      toolCalls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | { id: string; role: "user"; content: string | ChatContentPart[] }
  | {
      id: string;
      role: "tool";
      toolCallId: string;
      content: string;
      error?: string;
    }
  | { id: string; role: "system"; content: string };

/**
 * Converts persisted `channel_messages` rows into AG-UI message objects including assistant
 * `toolCalls` and `tool` result messages so resumed `approval_resume` turns deliver the user's answer.
 */
export function toAgUiMessages(
  messages: readonly ChannelMessageRecord[],
): ChatAgUiMessage[] {
  const out: ChatAgUiMessage[] = [];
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

      const content: ChatContentPart[] = [];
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
      out.push({ id: msg.id, role: "system", content: text });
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
