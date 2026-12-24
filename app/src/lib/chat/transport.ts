import type { RunErrorCategory } from "@openbot/shared/run-error";
import { DefaultChatTransport } from "ai";
import { tryClient } from "@/lib/client";
import {
  type BotChatMessage,
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  type ChatMessagesResponse,
  type SubmitToolOutputPayload,
} from "./types";

export function chatBasePath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}`;
}

export function chatMessagesPath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}/messages`;
}

export function chatStreamPath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}/stream`;
}

export function chatStopPath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}/stop`;
}

export function chatSteerPath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}/steer`;
}

export function chatErrorReportPath(threadId: string): string {
  return `/api/chat/${encodeURIComponent(threadId)}/error-report`;
}

function normalizeHeaderRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Adapter that hands `DefaultChatTransport` a request function routed strictly through
 * `tryClient` (`app/src/lib/client.ts`), preserving reachability tracking, client version
 * headers, credentials, and zero direct global `fetch()` calls.
 */
function transportRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const headers = normalizeHeaderRecord(init?.headers);
  let body: unknown;
  if (typeof init?.body === "string" && init.body.length > 0) {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  return tryClient(url, {
    method: init?.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
}

export type BotChatTransportOptions = {
  /** Dynamic getter for optional per-turn model override / reasoning effort. */
  getTurnOptions?: () => { modelOverride?: string; effort?: string };
};

/**
 * Creates an AI SDK `DefaultChatTransport` wired to BotOS's `/api/chat/:threadId*` endpoints:
 * - `POST /api/chat/:threadId` with `{ message: { id, parts }, modelOverride?, effort? }`
 * - `GET /api/chat/:threadId/stream` for `resume: true` / `resumeStream()`
 * - `x-botos-chat: 1` same-origin CSRF header on every request.
 */
type TransportFetch = NonNullable<
  ConstructorParameters<typeof DefaultChatTransport<BotChatMessage>>[0]
>["fetch"];

export function createBotChatTransport(
  threadId: string,
  options: BotChatTransportOptions = {},
): DefaultChatTransport<BotChatMessage> {
  const baseApi = chatBasePath(threadId);
  const streamApi = chatStreamPath(threadId);

  return new DefaultChatTransport<BotChatMessage>({
    api: baseApi,
    credentials: "include",
    headers: {
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
    fetch: transportRequest as unknown as TransportFetch,
    prepareSendMessagesRequest: ({ messages, trigger, body }) => {
      const latest = messages.at(-1);
      const turn = options.getTurnOptions?.() ?? {};
      const extra =
        body && typeof body === "object"
          ? (body as Record<string, unknown>)
          : {};
      const isRetry = trigger === "regenerate-message" || extra.retry === true;
      const modelOverride =
        typeof extra.modelOverride === "string"
          ? extra.modelOverride
          : turn.modelOverride;
      const effort =
        typeof extra.effort === "string" ? extra.effort : turn.effort;
      const includeMessage =
        latest !== undefined && (!isRetry || latest.role === "user");

      return {
        api: baseApi,
        headers: {
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: {
          ...(isRetry ? { retry: true } : {}),
          ...(includeMessage
            ? {
                message: {
                  id: latest.id,
                  parts: latest.parts,
                },
              }
            : {}),
          ...(modelOverride ? { modelOverride } : {}),
          ...(effort ? { effort } : {}),
        },
      };
    },
    prepareReconnectToStreamRequest: () => ({
      api: streamApi,
      headers: {
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
    }),
  });
}

/** Load persisted messages and any active/paused run for a thread (`GET /api/chat/:threadId/messages`). */
export async function fetchChatMessages(
  threadId: string,
  signal?: AbortSignal,
): Promise<ChatMessagesResponse> {
  const response = await tryClient(chatMessagesPath(threadId), {
    method: "GET",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : "Couldn't load this conversation.",
    );
  }
  const data = (await response.json()) as Partial<ChatMessagesResponse>;
  return {
    messages: Array.isArray(data.messages) ? data.messages : [],
    activeRun: data.activeRun ?? null,
  };
}

/** Stop the active run cleanly (`POST /api/chat/:threadId/stop`). */
export async function stopChatRun(
  threadId: string,
): Promise<{ stopped: boolean; runId?: string; status?: string }> {
  const response = await tryClient(chatStopPath(threadId), {
    method: "POST",
    headers: {
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
  });
  if (response.status === 409) {
    return { stopped: false };
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : "Couldn't stop this reply.",
    );
  }
  return (await response.json()) as {
    stopped: boolean;
    runId?: string;
    status?: string;
  };
}

/** Inject a live steering message into the active Pi run (`POST /api/chat/:threadId/steer`). */
export async function steerChatRun(
  threadId: string,
  message: string,
): Promise<{ steered: boolean }> {
  const response = await tryClient(chatSteerPath(threadId), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
    body: JSON.stringify({ message }),
  });
  if (response.status === 409) {
    return { steered: false };
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : "Couldn't steer this reply.",
    );
  }
  return (await response.json()) as { steered: boolean };
}

/** Submit a human-wait / decision tool output via one-shot CAS (`POST /api/chat/:threadId`). */
export async function postToolOutput(
  threadId: string,
  payload: SubmitToolOutputPayload,
  options: {
    modelOverride?: string;
    effort?: string;
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  return tryClient(chatBasePath(threadId), {
    method: "POST",
    headers: {
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
    body: {
      toolOutput: payload,
      ...(options.modelOverride
        ? { modelOverride: options.modelOverride }
        : {}),
      ...(options.effort ? { effort: options.effort } : {}),
    },
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export type ReportChatRunErrorPayload = {
  botId?: string;
  runId?: string;
  rawMessage: string;
};

/** Record a user-flagged run error for analytics (`POST /api/chat/:threadId/error-report`). */
export async function reportChatRunError(
  threadId: string,
  payload: ReportChatRunErrorPayload,
): Promise<{ logged: boolean; category?: RunErrorCategory }> {
  const response = await tryClient(chatErrorReportPath(threadId), {
    method: "POST",
    headers: {
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
    body: payload,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string" ? body.error : "Couldn't log this error.",
    );
  }
  return (await response.json()) as {
    logged: boolean;
    category?: RunErrorCategory;
  };
}
