import type { Context } from "hono";
import { AgentNotFoundError } from "../agents/profile-store";
import {
  type AgentChannel,
  type ChannelActivity,
  ChannelNotFoundError,
  ChannelNotOwnerError,
  ChannelPackageOwnedError,
  ChannelSearchInputError,
  type ChannelSummary,
} from "./channel-types";
import { MAX_TITLE_GRAPHEMES, oneLine } from "./text";
import { type ChannelWork, channelWorkDto } from "./working";

type ChannelInputParseResult =
  | { ok: true; value: { agentIds: string[]; title?: string } }
  | { ok: false; error: string };

type ChannelInputObject = { agentIds?: unknown; title?: unknown };

type ActivityInputParseResult =
  | { ok: true; value: ChannelActivity }
  | { ok: false; error: string };

export const MAX_CHOSEN_TITLE_GRAPHEMES = MAX_TITLE_GRAPHEMES;

export function isChannelInputObject(
  input: unknown,
): input is ChannelInputObject {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function parseTitleInput(
  input: unknown,
): { ok: true; title: string | null } | { ok: false; error: string } {
  if (!isChannelInputObject(input) || !("title" in input)) {
    return { ok: false, error: "Send the new name as title." };
  }
  const { title } = input as { title: unknown };
  if (title === null) return { ok: true, title: null };
  if (typeof title !== "string") {
    return { ok: false, error: "The name must be text." };
  }
  const line = oneLine(title, Number.MAX_SAFE_INTEGER);
  if (!line) return { ok: true, title: null };
  if (
    Array.from(new Intl.Segmenter().segment(line)).length >
    MAX_CHOSEN_TITLE_GRAPHEMES
  ) {
    return {
      ok: false,
      error: `Keep the name to ${MAX_CHOSEN_TITLE_GRAPHEMES} characters or fewer.`,
    };
  }
  return { ok: true, title: line };
}

export function parseChannelInput(input: unknown): ChannelInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Channel input must be a JSON object." };
  }
  if (!Array.isArray(input.agentIds) || input.agentIds.length === 0) {
    return { ok: false, error: "Agent IDs must be a non-empty array." };
  }

  const agentIds: string[] = [];
  for (const agentId of input.agentIds) {
    if (typeof agentId !== "string" || agentId.trim().length === 0) {
      return { ok: false, error: "Agent IDs must be non-empty strings." };
    }
    agentIds.push(agentId.trim());
  }

  if (new Set(agentIds).size !== agentIds.length) {
    return { ok: false, error: "Agent IDs must be unique." };
  }

  let title: string | undefined;
  if (input.title !== undefined) {
    const parsedTitle = parseTitleInput({ title: input.title });
    if (!parsedTitle.ok) return { ok: false, error: parsedTitle.error };
    if (parsedTitle.title !== null) title = parsedTitle.title;
  }

  return {
    ok: true,
    value: {
      agentIds: agentIds.sort(),
      ...(title !== undefined ? { title } : {}),
    },
  };
}

export function parseActivityInput(
  input: unknown,
  now: Date = new Date(),
): ActivityInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Activity must be a JSON object." };
  }
  const object = input as { text?: unknown; agentId?: unknown; at?: unknown };

  if (typeof object.text !== "string" || object.text.trim().length === 0) {
    return { ok: false, error: "Text is required." };
  }
  if (object.agentId !== null && typeof object.agentId !== "string") {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (
    typeof object.agentId === "string" &&
    object.agentId.trim().length === 0
  ) {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (typeof object.at !== "string") {
    return { ok: false, error: "Timestamp is required." };
  }
  const reported = new Date(object.at);
  if (Number.isNaN(reported.getTime())) {
    return { ok: false, error: "Timestamp must be an ISO-8601 date." };
  }
  const at = reported.getTime() > now.getTime() ? now : reported;

  return {
    ok: true,
    value: {
      agentId:
        typeof object.agentId === "string" ? object.agentId.trim() : null,
      at,
      text: object.text,
    },
  };
}

type ChannelWire = Omit<AgentChannel, "lastMessageAt"> & {
  lastMessageAt: string | null;
};

export function channelDto(channel: AgentChannel): ChannelWire {
  return {
    id: channel.id,
    name: channel.name,
    agentIds: channel.agentIds,
    threadId: channel.threadId,
    active: channel.active,
    lastMessageAt: channel.lastMessageAt?.toISOString() ?? null,
    ...(channel.title !== undefined ? { title: channel.title } : {}),
  };
}

export function channelSummaryDto(
  channel: ChannelSummary,
  work: readonly ChannelWork[],
) {
  return {
    ...channelDto(channel),
    summary: channel.summary,
    opening: channel.opening,
    lastMessage: channel.lastMessage,
    lastMessagePreview: channel.lastMessagePreview,
    lastMessageAgentId: channel.lastMessageAgentId,
    createdAt: channel.createdAt.toISOString(),
    pinned: channel.pinned,
    lastReadAt: channel.lastReadAt?.toISOString() ?? null,
    canRename: channel.canRename,
    task: channel.task,
    work: work.map(channelWorkDto),
    ...(work.length > 0 ? { busy: true } : {}),
  };
}

export function mapStoreError(context: Context, error: unknown): Response {
  if (error instanceof AgentNotFoundError) {
    return context.json({ error: "Couldn't find that Bot." }, 404);
  }
  if (error instanceof ChannelNotFoundError) {
    return context.json({ error: "Couldn't find that conversation." }, 404);
  }
  if (error instanceof ChannelNotOwnerError) {
    return context.json(
      {
        error: "Only the person who started this conversation can rename it.",
      },
      403,
    );
  }
  if (error instanceof ChannelSearchInputError) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof ChannelPackageOwnedError) {
    return context.json(
      { error: "This conversation is built in and can't be deleted." },
      409,
    );
  }
  throw error;
}
