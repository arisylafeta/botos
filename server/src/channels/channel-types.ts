import { createHash } from "node:crypto";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import { parsePageLimit } from "../paging";
import { plainLine } from "./text";
import type { ChannelWork } from "./working";

export type AgentChannel = {
  id: string;
  name: string;
  agentIds: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: Date | null;
  title?: string | null;
};

export type ChannelSummary = AgentChannel & {
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
  lastMessagePreview: string | null;
  lastMessageAgentId: string | null;
  createdAt: Date;
  pinned: boolean;
  lastReadAt: Date | null;
  canRename: boolean;
  task: boolean;
};

export type ChannelActivity = {
  text: string;
  agentId: string | null;
  at: Date;
};

export type ChannelPage = {
  channels: ChannelSummary[];
  nextCursor: string | null;
};

export type ChannelQuery = { cursor?: string; limit?: number };

export type ChannelSearchQuery = {
  query: string;
  cursor?: string;
  limit?: number;
};

export type ChannelCursor = { pinned: boolean; recency: string; id: string };

export type ChannelTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

export type ChannelStore = {
  create(
    actor: AgentActor,
    agentIds: string[],
    transaction?: ChannelTransaction,
    options?: { title?: string | null },
  ): Promise<AgentChannel>;
  direct(actor: AgentActor, agentId: string): Promise<AgentChannel>;
  get(actor: AgentActor, channelId: string): Promise<AgentChannel | null>;
  list(actor: AgentActor, query?: ChannelQuery): Promise<ChannelPage>;
  search(actor: AgentActor, query: ChannelSearchQuery): Promise<ChannelPage>;
  setPinned(
    actor: AgentActor,
    channelId: string,
    pinned: boolean,
  ): Promise<void>;
  markRead(actor: AgentActor, channelId: string): Promise<void>;
  rename(
    actor: AgentActor,
    channelId: string,
    title: string | null,
  ): Promise<string | null>;
  softDelete(
    actor: AgentActor,
    channelId: string,
    discardFailedStart?: boolean,
  ): Promise<boolean>;
  recordActivity(
    actor: AgentActor,
    channelId: string,
    activity: ChannelActivity,
    source?: { id: string; enrichFrom?: string },
  ): Promise<void>;
  signalBusy(threadId: string, busy: boolean): Promise<void>;
  signalChannelBusy(
    actor: AgentActor,
    channelId: string,
    busy: boolean,
  ): Promise<void>;
  signalWork(threadId: string): Promise<void>;
  workIn(
    actor: AgentActor,
    channels: readonly { id: string; threadId: string }[],
  ): Promise<Map<string, ChannelWork[]>>;
};

export const DEFAULT_CHANNEL_PAGE = 50;
export const MAX_CHANNEL_PAGE = 200;
export const DEFAULT_SEARCH_PAGE = 20;
export const MAX_SEARCH_PAGE = 50;
export const MIN_SEARCH_CODE_POINTS = 2;
export const MAX_SEARCH_CODE_POINTS = 200;
export const MAX_PREVIEW_GRAPHEMES = 140;

export const SEARCH_TOO_SHORT_ERROR =
  "Type at least 2 characters to search history.";
export const SEARCH_TOO_LONG_ERROR =
  "Keep your search to 200 characters or fewer.";
export const SEARCH_CONTROL_ERROR =
  "Your search can't include control characters.";
export const SEARCH_CURSOR_ERROR =
  "These results are out of date. Search again.";

const CURSOR_RECENCY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function encodeChannelCursor(cursor: ChannelCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeChannelCursor(
  value: string | undefined,
): ChannelCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as ChannelCursor;
    return typeof parsed?.id === "string" &&
      typeof parsed?.recency === "string" &&
      CURSOR_RECENCY.test(parsed.recency) &&
      !Number.isNaN(Date.parse(parsed.recency)) &&
      typeof parsed?.pinned === "boolean"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeChannelSearch(raw: string): string {
  return raw.trim().normalize("NFC");
}

export function channelSearchProblem(query: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters must be rejected
  if (/[\u0000-\u001f\u007f]/.test(query)) return SEARCH_CONTROL_ERROR;
  const codePoints = Array.from(query).length;
  if (codePoints < MIN_SEARCH_CODE_POINTS) return SEARCH_TOO_SHORT_ERROR;
  if (codePoints > MAX_SEARCH_CODE_POINTS) return SEARCH_TOO_LONG_ERROR;
  return null;
}

function searchTag(query: string): string {
  return createHash("sha256")
    .update(query, "utf8")
    .digest("base64url")
    .slice(0, 22);
}

export function encodeChannelSearchCursor(
  cursor: ChannelCursor,
  query: string,
): string {
  return Buffer.from(
    JSON.stringify({ ...cursor, q: searchTag(query) }),
    "utf8",
  ).toString("base64url");
}

export function decodeChannelSearchCursor(
  value: string,
  query: string,
): ChannelCursor | undefined {
  const cursor = decodeChannelCursor(value);
  if (!cursor) return undefined;
  const { q } = cursor as ChannelCursor & { q?: unknown };
  if (q !== searchTag(query)) return undefined;
  return { pinned: cursor.pinned, recency: cursor.recency, id: cursor.id };
}

export function parseChannelSearchParams(
  params: URLSearchParams,
): { ok: true; value: ChannelSearchQuery } | { ok: false; error: string } {
  const query = normalizeChannelSearch(params.get("q") ?? "");
  const problem = channelSearchProblem(query);
  if (problem) return { ok: false, error: problem };

  const limit = parsePageLimit(params.get("limit"), MAX_SEARCH_PAGE);
  if (!limit.ok) return { ok: false, error: limit.error };

  const cursor = params.get("cursor") || null;
  if (cursor !== null && !decodeChannelSearchCursor(cursor, query)) {
    return { ok: false, error: SEARCH_CURSOR_ERROR };
  }

  return {
    ok: true,
    value: {
      query,
      ...(cursor !== null ? { cursor } : {}),
      ...(limit.limit !== undefined ? { limit: limit.limit } : {}),
    },
  };
}

export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function truncatePreview(text: string): string | null {
  const line = plainLine(text, MAX_PREVIEW_GRAPHEMES);
  return line.length > 0 ? line : null;
}

export function previewFromParts(parts: unknown): string | null {
  if (!Array.isArray(parts)) return null;
  const texts: string[] = [];
  let hasFile = false;
  let hasTool = false;

  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const candidate = part as { type?: unknown; text?: unknown };
    if (candidate.type === "text" && typeof candidate.text === "string") {
      if (candidate.text.trim().length > 0) texts.push(candidate.text);
    } else if (candidate.type === "file") {
      hasFile = true;
    } else if (
      typeof candidate.type === "string" &&
      candidate.type.startsWith("tool-")
    ) {
      hasTool = true;
    }
  }

  if (texts.length > 0) return truncatePreview(texts.join(" "));
  if (hasFile) return "Sent an attachment";
  if (hasTool) return "Used a tool";
  return null;
}

export function previewFromGroupMessage(
  text: string,
  details?: unknown,
): string | null {
  const cleaned = truncatePreview(text);
  if (cleaned) return cleaned;
  const attachments = (details as { attachments?: unknown } | null | undefined)
    ?.attachments;
  if (Array.isArray(attachments) && attachments.length > 0) {
    return "Sent an attachment";
  }
  return null;
}

export function deduplicateDirectChannels<
  T extends Pick<
    ChannelSummary,
    "id" | "agentIds" | "pinned" | "lastMessageAt" | "createdAt" | "task"
  >,
>(items: readonly T[]): T[] {
  const rank = (left: T, right: T): number => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    const leftRecency = (left.lastMessageAt ?? left.createdAt).getTime();
    const rightRecency = (right.lastMessageAt ?? right.createdAt).getTime();
    if (leftRecency !== rightRecency) return rightRecency - leftRecency;
    return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
  };

  const canonicalByBot = new Map<string, T>();
  for (const item of items) {
    if (item.task || item.agentIds.length !== 1) continue;
    const botId = item.agentIds[0];
    if (!botId) continue;
    const existing = canonicalByBot.get(botId);
    if (!existing || rank(item, existing) < 0) {
      canonicalByBot.set(botId, item);
    }
  }

  return items.filter((item) => {
    if (item.task || item.agentIds.length !== 1) return true;
    const botId = item.agentIds[0];
    if (!botId) return true;
    return canonicalByBot.get(botId)?.id === item.id;
  });
}

export class ChannelNotFoundError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was not found.`);
    this.name = "ChannelNotFoundError";
  }
}

export class ChannelNotOwnerError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was started by somebody else.`);
    this.name = "ChannelNotOwnerError";
  }
}

export class ChannelSearchInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelSearchInputError";
  }
}

export class ChannelPackageOwnedError extends Error {
  constructor(id: string) {
    super(`Channel ${id} is defined by the deployment package.`);
    this.name = "ChannelPackageOwnedError";
  }
}
