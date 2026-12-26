import type { ListShape } from "../../../server/src/plugins/result-fit";

export type ActionShape = {
  request?(args: Record<string, unknown>): Record<string, unknown>;
  answer(data: Record<string, unknown>): Record<string, unknown>;
  list?: ListShape;
};

export const GMAIL_LISTING_PAGE = 20;

export function gmailListingNote(data: Record<string, unknown>): string {
  const base = `This listing holds each message's sender, recipients, subject, time, labels and Gmail's snippet, at most ${GMAIL_LISTING_PAGE} per call. Bodies are left out so a whole page fits: read any message in full with GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID and its messageId.`;
  const token = data.nextPageToken;
  if (typeof token !== "string" || token === "") return base;
  const shown = Array.isArray(data.messages) ? data.messages.length : 0;
  const estimate =
    typeof data.resultSizeEstimate === "number"
      ? ` of about ${data.resultSizeEstimate} that match`
      : "";
  return `${base} This page holds ${shown}${estimate}, so it is not the whole answer: before answering about these messages as a whole, call GMAIL_FETCH_EMAILS again with the same query and page_token "${token}", and keep following nextPageToken until it comes back empty.`;
}

function listingPage(asked: unknown): unknown {
  if (asked === undefined || asked === null) return GMAIL_LISTING_PAGE;
  if (typeof asked !== "number" || !Number.isFinite(asked)) return asked;
  return Math.min(asked, GMAIL_LISTING_PAGE);
}

const KEPT_HEADERS = new Set(["cc", "reply-to"]);

function keptHeaders(payload: unknown): Record<string, string> | null {
  if (!payload || typeof payload !== "object") return null;
  const headers = (payload as { headers?: unknown }).headers;
  if (!Array.isArray(headers)) return null;
  const kept: Record<string, string> = {};
  for (const header of headers) {
    if (!header || typeof header !== "object") continue;
    const { name, value } = header as { name?: unknown; value?: unknown };
    if (typeof name !== "string" || typeof value !== "string") continue;
    if (KEPT_HEADERS.has(name.toLowerCase())) kept[name] = value;
  }
  return Object.keys(kept).length > 0 ? kept : null;
}

export function leanMessage(message: unknown): unknown {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return message;
  }
  const { payload, messageText, attachmentList, preview, ...rest } =
    message as Record<string, unknown>;
  const lean: Record<string, unknown> = { ...rest };
  const headers = keptHeaders(payload);
  if (headers) lean.headers = headers;
  if (typeof messageText === "string" && messageText.trim() !== "") {
    lean.messageText = messageText;
  }
  if (Array.isArray(attachmentList) && attachmentList.length > 0) {
    lean.attachmentList = attachmentList;
  }
  if (preview && typeof preview === "object" && !Array.isArray(preview)) {
    const { subject, ...kept } = preview as Record<string, unknown>;
    lean.preview =
      subject !== undefined && subject !== rest.subject
        ? { ...kept, subject }
        : kept;
  } else if (preview !== undefined) {
    lean.preview = preview;
  }
  return lean;
}

const SHAPES: Record<string, ActionShape> = {
  GMAIL_FETCH_EMAILS: {
    request: (args) => ({
      ...args,
      include_payload: false,
      verbose: false,
      max_results: listingPage(args.max_results),
    }),
    answer: (data) =>
      Array.isArray(data.messages)
        ? {
            openbot_note: gmailListingNote(data),
            ...data,
            messages: data.messages.map(leanMessage),
          }
        : data,
    list: {
      key: "messages",
      dropWhenCut: ["nextPageToken", "openbot_note"],
      rest: (shown) =>
        `call GMAIL_FETCH_EMAILS again with the same arguments and max_results set to ${shown}, then follow nextPageToken until it comes back empty`,
    },
  },
  GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
    answer: (data) =>
      typeof data.messageId === "string"
        ? (leanMessage(data) as Record<string, unknown>)
        : data,
  },
  GMAIL_FETCH_MESSAGE_BY_THREAD_ID: {
    answer: (data) =>
      Array.isArray(data.messages)
        ? { ...data, messages: data.messages.map(leanMessage) }
        : data,
    list: {
      key: "messages",
      dropWhenCut: [],
      rest: (_shown, leftOut) => {
        const ids = leftOut
          .map((message) =>
            message && typeof message === "object"
              ? (message as { messageId?: unknown }).messageId
              : undefined,
          )
          .filter((id): id is string => typeof id === "string");
        return `read each in full with GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID, one call per messageId: ${ids.join(", ")}`;
      },
    },
  },
};

export function shapeOf(toolName: string): ActionShape | null {
  return Object.hasOwn(SHAPES, toolName)
    ? (SHAPES[toolName] as ActionShape)
    : null;
}
