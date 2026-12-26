import { attachmentUrl } from "@openbot/shared/attachments";
import { answeredBy } from "@openbot/shared/handoff-markers";
import type { AuditInitiator } from "../audit";
import { type AgUiBaseEvent, AgUiEventType } from "../runtime/pi-agent";
import { textOf } from "./message-text";

export class ThreadBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThreadBusyError";
  }
}

export type ClonedHandoffFile = {
  id: string;
  sourceId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
};

export type HandoffWork = {
  fromBotId: string;
  toBotId: string;
  actorId: string;
  threadId: string;
  runId: string;
  depth: number;
  initiator?: AuditInitiator;
  task: string;
  constraints?: string;
  expecting?: string;
  fromName?: string;
  toName?: string;
  attachments?: string[];
  answerIn?: string;
  answer?: string;
};

export type HandoffDelivery = {
  deliver: (input: {
    work: HandoffWork;
    message: string;
    shown?: string;
    assertion: string;
  }) => Promise<{ answer: string | null }>;
};

export type HandoffRunReport = {
  delivered: string[];
  skipped: { key: string; reason: string }[];
};

export type EventStream = {
  subscribe(observer: {
    next?: (event: AgUiBaseEvent) => void;
    error?: (err: unknown) => void;
    complete?: () => void;
  }): { unsubscribe(): void };
};

export function parseHandoffWork(payload: unknown): HandoffWork | null {
  if (!payload || typeof payload !== "object") return null;
  const r = payload as Record<string, unknown>;
  if (typeof r.toBotId !== "string" || typeof r.threadId !== "string")
    return null;
  return {
    fromBotId: typeof r.fromBotId === "string" ? r.fromBotId : "",
    toBotId: r.toBotId,
    actorId: typeof r.actorId === "string" ? r.actorId : "",
    threadId: r.threadId,
    runId: typeof r.runId === "string" ? r.runId : "",
    depth: typeof r.depth === "number" ? r.depth : 0,
    ...(r.initiator && typeof r.initiator === "object"
      ? { initiator: r.initiator as AuditInitiator }
      : {}),
    task: typeof r.task === "string" ? r.task : "",
    ...(typeof r.constraints === "string"
      ? { constraints: r.constraints }
      : {}),
    ...(typeof r.expecting === "string" ? { expecting: r.expecting } : {}),
    ...(typeof r.fromName === "string" ? { fromName: r.fromName } : {}),
    ...(typeof r.toName === "string" ? { toName: r.toName } : {}),
    ...(Array.isArray(r.attachments)
      ? {
          attachments: r.attachments.filter(
            (id): id is string => typeof id === "string",
          ),
        }
      : {}),
    ...(typeof r.answerIn === "string" ? { answerIn: r.answerIn } : {}),
    ...(typeof r.answer === "string" ? { answer: r.answer } : {}),
  };
}

export function conversationOnly(
  messages: readonly unknown[],
): readonly unknown[] {
  return messages.filter((m) => {
    if (typeof m !== "object" || m === null) return false;
    const { role, content } = m as { role?: unknown; content?: unknown };
    return (
      (role === "user" || role === "assistant") && textOf(content).length > 0
    );
  });
}

function attachmentIdFromUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const prefix = attachmentUrl("");
  if (!url.startsWith(prefix)) return null;
  const id = url.slice(prefix.length);
  return id.length > 0 ? id : null;
}

export function inConversation(
  prior: readonly unknown[],
  work: HandoffWork,
  message: string,
  names: ReadonlyMap<string, string> = new Map(),
  attachments?: {
    stripForeignAttachments?: boolean;
    clonedBySourceId?: ReadonlyMap<string, ClonedHandoffFile>;
    clonedFiles?: readonly ClonedHandoffFile[];
  },
): string | unknown[] {
  const clonedBySource = attachments?.clonedBySourceId ?? new Map();
  const clonedFiles = attachments?.clonedFiles ?? [];
  const stripForeign = Boolean(attachments?.stripForeignAttachments);
  const includedIds = new Set<string>();
  const toPart = (f: ClonedHandoffFile) => ({
    type: f.mimeType.toLowerCase().startsWith("image/") ? "image" : "document",
    source: { type: "url", value: f.url, mimeType: f.mimeType },
    metadata: { attachmentId: f.id, filename: f.name },
  });
  if (prior.length === 0 && clonedFiles.length === 0) return message;
  const asker = work.fromName ?? work.fromBotId;
  const self = work.toName ?? work.toBotId;
  const speakerOf = (t: { id?: unknown; role?: unknown }) => {
    if (t.role === "user") return "The person";
    const ans = answeredBy(String(t.id));
    if (ans === null) return asker;
    if (ans === work.toBotId) return `You (${self}), answering ${asker}`;
    const name = names.get(ans);
    return name
      ? `${name}, another Bot, answering ${asker}`
      : `Another Bot, answering ${asker}`;
  };
  const parts: unknown[] = [];
  if (prior.length > 0) {
    parts.push({
      type: "text",
      text: `The conversation so far, between the person and ${asker}, for context. The person was talking to ${asker}, not to you: where it asks for ${self}, that is the request below, and you are the one answering it.`,
    });
  }
  for (const turn of prior) {
    const { id, role, content } = turn as {
      id?: unknown;
      role?: unknown;
      content?: unknown;
    };
    parts.push({
      type: "text",
      text: `${speakerOf({ id, role })}: ${textOf(content)}`,
    });
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        typeof part !== "object" ||
        part === null ||
        (part as { type?: unknown }).type === "text"
      )
        continue;
      const rawSrc = (part as { source?: { type?: unknown; value?: unknown } })
        .source;
      const url =
        rawSrc?.type === "url" ? rawSrc.value : (part as { url?: unknown }).url;
      const localId = attachmentIdFromUrl(url);
      if (localId && stripForeign) {
        const cloned = clonedBySource.get(localId);
        if (cloned) {
          includedIds.add(cloned.id);
          parts.push(toPart(cloned));
        } else {
          const fn = (part as { metadata?: { filename?: unknown } }).metadata
            ?.filename;
          const label =
            typeof fn === "string" && fn.trim() ? `"${fn.trim()}"` : "file";
          parts.push({
            type: "text",
            text: `[attachment ${label} from the asking conversation was not forwarded]`,
          });
        }
        continue;
      }
      parts.push(part);
    }
  }
  parts.push({ type: "text", text: message });
  for (const file of clonedFiles) {
    if (!includedIds.has(file.id)) parts.push(toPart(file));
  }
  return parts.every((p) => (p as { type?: unknown }).type === "text")
    ? parts.map((p) => (p as { text: string }).text).join("\n\n")
    : parts;
}

export async function acquireWhenFree(
  acquire: () => Promise<{ runId: string } | null>,
  waitMs: number,
  paused: AbortSignal,
): Promise<{ runId: string } | null> {
  const giveUpAt = Date.now() + waitMs;
  let delayMs = 250;
  for (;;) {
    paused.throwIfAborted();
    const held = await acquire();
    if (held) return held;
    const left = giveUpAt - Date.now();
    if (left <= 0) return null;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        paused.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(delayMs, left));
      paused.addEventListener("abort", done, { once: true });
    });
    delayMs = Math.min(delayMs * 2, 2_000);
  }
}

export function settled(
  events: EventStream,
  deadlineMs: number,
  paused: AbortSignal,
  stop: () => Promise<unknown> | undefined,
  timedOut: () => string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let failure: Error | undefined;
    let done = false;
    let stopping = false;
    let sub: { unsubscribe: () => void } | undefined;
    const finish = (cb: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      paused.removeEventListener("abort", onPause);
      sub?.unsubscribe();
      cb();
    };
    const onPause = () => {
      stopping = true;
      void Promise.resolve(stop()).finally(() =>
        finish(() => reject(paused.reason)),
      );
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(timedOut()))),
      deadlineMs,
    );
    if (paused.aborted) {
      onPause();
      return;
    }
    paused.addEventListener("abort", onPause, { once: true });
    sub = events.subscribe({
      next: (ev) => {
        if (ev.type === AgUiEventType.RUN_ERROR) {
          failure = new Error(
            (ev as { message?: string }).message ?? "the run ended in an error",
          );
        }
      },
      error: (err: unknown) =>
        finish(() =>
          stopping
            ? reject(paused.reason)
            : reject(err instanceof Error ? err : new Error(String(err))),
        ),
      complete: () =>
        finish(() =>
          stopping
            ? reject(paused.reason)
            : failure
              ? reject(failure)
              : resolve(),
        ),
    });
    if (done) sub.unsubscribe();
  });
}
