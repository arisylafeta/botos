/** A persisted chat message, in the shape `getThreadMessages` returns. */
export type StoredMessage = {
  id: string;
  role: string;
  content: unknown;
  activityType: string | null;
  toolCalls: { id: string; name: string; args: string }[] | null;
  toolCallId: string | null;
  position: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolCallsOf(
  value: unknown,
): { id: string; name: string; args: string }[] | null {
  if (!Array.isArray(value)) return null;
  const calls: { id: string; name: string; args: string }[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    const name =
      typeof item.name === "string"
        ? item.name
        : isRecord(item.function) && typeof item.function.name === "string"
          ? item.function.name
          : "";
    const args =
      typeof item.args === "string"
        ? item.args
        : isRecord(item.function) && typeof item.function.arguments === "string"
          ? item.function.arguments
          : "";
    calls.push({ id: item.id, name, args });
  }
  return calls.length > 0 ? calls : null;
}

function messageFromRaw(
  raw: Record<string, unknown>,
  position: number,
): StoredMessage | null {
  if (typeof raw.id !== "string" || raw.id === "") return null;
  return {
    id: raw.id,
    role: typeof raw.role === "string" ? raw.role : "assistant",
    content: raw.content ?? "",
    activityType:
      typeof raw.activityType === "string" ? raw.activityType : null,
    toolCalls: toolCallsOf(raw.toolCalls),
    toolCallId: typeof raw.toolCallId === "string" ? raw.toolCallId : null,
    position,
  };
}

/**
 * Fold AG-UI events into the thread transcript the runtime reads back.
 *
 * `RUN_STARTED.input.messages` carries the history the run was given, including
 * the new user message. Text and tool events append the assistant's reply.
 * A message id that is already stored is left where it is, so a later run that
 * resends history does not duplicate it. That is what lets the runtime's
 * `fields=id` read skip messages it has already persisted.
 *
 * `MESSAGES_SNAPSHOT` is the endpoint's account of the whole thread (remote
 * agents such as ag-ui-langgraph finish a run with one). It replaces the
 * transcript: new messages are inserted, corrections overwrite the stored row,
 * and ids the snapshot no longer contains are dropped. `replace` says so.
 */
export function projectMessages(
  existing: StoredMessage[],
  events: Record<string, unknown>[],
): { messages: StoredMessage[]; replace: boolean } {
  let replace = false;
  const byId = new Map<string, StoredMessage>(
    existing.map((message) => [
      message.id,
      {
        ...message,
        toolCalls: message.toolCalls
          ? message.toolCalls.map((call) => ({ ...call }))
          : null,
      },
    ]),
  );
  let position =
    existing.reduce((max, message) => Math.max(max, message.position), -1) + 1;

  const ensure = (id: string, role: string): StoredMessage => {
    const found = byId.get(id);
    if (found) return found;
    const created: StoredMessage = {
      id,
      role,
      content: "",
      activityType: null,
      toolCalls: null,
      toolCallId: null,
      position: position++,
    };
    byId.set(id, created);
    return created;
  };

  for (const event of events) {
    const type = event.type;
    if (type === "MESSAGES_SNAPSHOT" && Array.isArray(event.messages)) {
      replace = true;
      const next = new Map<string, StoredMessage>();
      let snapshotPosition = 0;
      for (const raw of event.messages) {
        if (!isRecord(raw)) continue;
        const message = messageFromRaw(raw, snapshotPosition);
        if (!message) continue;
        snapshotPosition += 1;
        next.set(message.id, message);
      }
      byId.clear();
      for (const [id, message] of next) byId.set(id, message);
      position = snapshotPosition;
      continue;
    }
    if (type === "RUN_STARTED" && isRecord(event.input)) {
      const messages = event.input.messages;
      if (!Array.isArray(messages)) continue;
      for (const raw of messages) {
        if (!isRecord(raw) || typeof raw.id !== "string" || byId.has(raw.id)) {
          continue;
        }
        byId.set(raw.id, {
          id: raw.id,
          role: typeof raw.role === "string" ? raw.role : "user",
          content: raw.content ?? "",
          activityType:
            typeof raw.activityType === "string" ? raw.activityType : null,
          toolCalls: toolCallsOf(raw.toolCalls),
          toolCallId:
            typeof raw.toolCallId === "string" ? raw.toolCallId : null,
          position: position++,
        });
      }
      continue;
    }
    if (type === "TEXT_MESSAGE_START" && typeof event.messageId === "string") {
      const message = ensure(
        event.messageId,
        typeof event.role === "string" ? event.role : "assistant",
      );
      if (typeof event.role === "string") message.role = event.role;
      continue;
    }
    if (
      type === "TEXT_MESSAGE_CONTENT" &&
      typeof event.messageId === "string" &&
      typeof event.delta === "string"
    ) {
      const message = ensure(event.messageId, "assistant");
      message.content =
        typeof message.content === "string"
          ? message.content + event.delta
          : event.delta;
      continue;
    }
    if (type === "TOOL_CALL_START" && typeof event.toolCallId === "string") {
      const parent =
        typeof event.parentMessageId === "string"
          ? event.parentMessageId
          : event.toolCallId;
      const message = ensure(parent, "assistant");
      message.toolCalls ??= [];
      if (!message.toolCalls.some((call) => call.id === event.toolCallId)) {
        message.toolCalls.push({
          id: event.toolCallId,
          name:
            typeof event.toolCallName === "string" ? event.toolCallName : "",
          args: "",
        });
      }
      continue;
    }
    if (
      type === "TOOL_CALL_ARGS" &&
      typeof event.toolCallId === "string" &&
      typeof event.delta === "string"
    ) {
      for (const message of byId.values()) {
        const call = message.toolCalls?.find(
          (item) => item.id === event.toolCallId,
        );
        if (call) call.args += event.delta;
      }
      continue;
    }
    if (type === "TOOL_CALL_RESULT") {
      const id =
        typeof event.messageId === "string"
          ? event.messageId
          : typeof event.toolCallId === "string"
            ? `result:${event.toolCallId}`
            : null;
      if (!id) continue;
      const message = ensure(id, "tool");
      if (typeof event.toolCallId === "string") {
        message.toolCallId = event.toolCallId;
      }
      if ("content" in event) message.content = event.content;
      else if (typeof event.delta === "string") {
        message.content =
          typeof message.content === "string"
            ? message.content + event.delta
            : event.delta;
      }
    }
  }

  return {
    messages: [...byId.values()].sort(
      (left, right) => left.position - right.position,
    ),
    replace,
  };
}

/** A tool call that ran to a result inside a completed exchange (a live voice delegation's). */
export type CompletedExchangeToolCall = {
  toolCallId: string;
  toolCallName: string;
  /** The call's arguments as the model streamed them: a JSON object, as a string. */
  argsJson: string;
  result: string;
};

/**
 * The AG-UI events one completed exchange is stored as: the user's message on `RUN_STARTED`, then
 * every tool call with its result under one assistant message of its own, then the assistant's text.
 *
 * Calls go BEFORE the text, and under their own `parentMessageId`, so `projectMessages` folds them
 * into `assistant(toolCalls) -> tool(result)… -> assistant(text)`: each call answered before the next
 * user message, which is what `sanitizeSeededHistory` keeps and what a chat renders as cards. A call
 * with an empty id or name is skipped, since nothing could pair a result with it.
 */
export function completedExchangeEvents(input: {
  threadId: string;
  runId: string;
  userText: string;
  assistantText: string;
  toolCalls?: readonly CompletedExchangeToolCall[];
  newId: () => string;
}): Record<string, unknown>[] {
  const { threadId, runId, userText, assistantText, newId } = input;
  const userMessageId = `msg-${newId()}`;
  const toolCallMessageId = `msg-${newId()}`;
  const assistantMessageId = `msg-${newId()}`;
  const toolCalls = (input.toolCalls ?? []).filter(
    (call) => call.toolCallId.trim() !== "" && call.toolCallName.trim() !== "",
  );
  return [
    {
      type: "RUN_STARTED",
      threadId,
      runId,
      input: {
        threadId,
        runId,
        messages: userText
          ? [{ id: userMessageId, role: "user", content: userText }]
          : [],
      },
    },
    ...toolCalls.flatMap((call) => [
      {
        type: "TOOL_CALL_START",
        toolCallId: call.toolCallId,
        toolCallName: call.toolCallName,
        parentMessageId: toolCallMessageId,
      },
      ...(call.argsJson
        ? [
            {
              type: "TOOL_CALL_ARGS",
              toolCallId: call.toolCallId,
              delta: call.argsJson,
            },
          ]
        : []),
      { type: "TOOL_CALL_END", toolCallId: call.toolCallId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `msg-${newId()}`,
        toolCallId: call.toolCallId,
        role: "tool",
        content: call.result,
      },
    ]),
    ...(assistantText
      ? [
          {
            type: "TEXT_MESSAGE_START",
            messageId: assistantMessageId,
            role: "assistant",
          },
          {
            type: "TEXT_MESSAGE_CONTENT",
            messageId: assistantMessageId,
            delta: assistantText,
          },
          { type: "TEXT_MESSAGE_END", messageId: assistantMessageId },
        ]
      : []),
    { type: "RUN_FINISHED", threadId, runId },
  ];
}

export function isRecordEvent(
  value: unknown,
): value is Record<string, unknown> {
  return isRecord(value);
}

export function terminalType(event: Record<string, unknown>): boolean {
  return event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
}
