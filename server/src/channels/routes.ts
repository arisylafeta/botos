import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { parsePageLimit } from "../paging";
import type { UserPreferencesStore } from "../user-preferences";
import {
  channelDto,
  channelSummaryDto,
  isChannelInputObject,
  mapStoreError,
  parseActivityInput,
  parseChannelInput,
  parseTitleInput,
} from "./channel-input";
import {
  type ChannelStore,
  MAX_CHANNEL_PAGE,
  parseChannelSearchParams,
} from "./channel-types";
import type { ChannelEventHub } from "./events";
import { upgradeWebSocket } from "./socket";
import { channelWorkDto } from "./working";

export {
  MAX_CHOSEN_TITLE_GRAPHEMES,
  parseActivityInput,
  parseChannelInput,
  parseTitleInput,
} from "./channel-input";
export {
  conversationCalled,
  conversationName,
  ROSTER_ORDER,
} from "./channel-roster";
export { createChannelStore } from "./channel-store";
export {
  type AgentChannel,
  type ChannelActivity,
  ChannelNotFoundError,
  ChannelNotOwnerError,
  ChannelPackageOwnedError,
  type ChannelPage,
  type ChannelQuery,
  ChannelSearchInputError,
  type ChannelSearchQuery,
  type ChannelStore,
  type ChannelSummary,
  channelSearchProblem,
  decodeChannelCursor,
  decodeChannelSearchCursor,
  deduplicateDirectChannels,
  encodeChannelCursor,
  encodeChannelSearchCursor,
  likeLiteral,
  MAX_PREVIEW_GRAPHEMES,
  MAX_SEARCH_CODE_POINTS,
  MAX_SEARCH_PAGE,
  MIN_SEARCH_CODE_POINTS,
  normalizeChannelSearch,
  parseChannelSearchParams,
  previewFromGroupMessage,
  previewFromParts,
  SEARCH_CONTROL_ERROR,
  SEARCH_CURSOR_ERROR,
  SEARCH_TOO_LONG_ERROR,
  SEARCH_TOO_SHORT_ERROR,
  truncatePreview,
} from "./channel-types";

export function createChannelRoutes(
  store: ChannelStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  events?: ChannelEventHub,
  auditStore?: AuditStore,
  preferences?: Pick<UserPreferencesStore, "claimStarterTour">,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  const recordDeleted = async (
    context: Context<{ Variables: AppVariables }>,
    channelId: string,
  ): Promise<void> => {
    if (!auditStore) return;
    const actor = context.var.actor;
    try {
      await recordAuditEvent(auditStore, {
        eventType: "channel.deleted",
        targetType: "channel",
        targetId: channelId,
        actorUserId: actor.id,
        payload: { mechanism: "soft" },
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "channel-audit-write-failed",
          eventType: "channel.deleted",
          channelId,
          error: String(error),
        }),
      );
    }
  };

  if (events) {
    routes.get(
      "/events",
      requireUser,
      upgradeWebSocket((context) => {
        const { id: userId } = context.var.actor;
        let detach = () => {};
        return {
          onOpen: (_event, ws) => {
            detach = events.register(userId, (payload) => ws.send(payload));
          },
          onClose: () => detach(),
          onError: () => detach(),
        };
      }),
    );
  }

  routes.post("/", requireUser, async (context) => {
    const parsed = parseChannelInput(
      await context.req.json().catch(() => null),
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);

    try {
      const channel =
        parsed.value.agentIds.length === 1
          ? await store.direct(
              context.var.actor,
              parsed.value.agentIds[0] as string,
            )
          : await store.create(
              context.var.actor,
              parsed.value.agentIds,
              undefined,
              parsed.value.title !== undefined
                ? { title: parsed.value.title }
                : undefined,
            );
      if (
        preferences &&
        channel.agentIds.length === 1 &&
        isStarterTourAgent(channel.agentIds[0] ?? "")
      ) {
        try {
          await preferences.claimStarterTour(context.var.actor.id, channel.id);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "starter-tour-claim-failed",
              channelId: channel.id,
              error: String(error),
            }),
          );
        }
      }
      return context.json({ channel: channelDto(channel) }, 201);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/", requireUser, async (context) => {
    try {
      const url = new URL(context.req.url);
      const parsed = parsePageLimit(
        url.searchParams.get("limit"),
        MAX_CHANNEL_PAGE,
      );
      if (!parsed.ok) return context.json({ error: parsed.error }, 400);
      const page = await store.list(context.var.actor, {
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      });

      const work = await store.workIn(context.var.actor, page.channels);
      return context.json({
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, work.get(channel.id) ?? []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/search", requireUser, async (context) => {
    const parsed = parseChannelSearchParams(
      new URL(context.req.url).searchParams,
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    try {
      const page = await store.search(context.var.actor, parsed.value);
      const work = await store.workIn(context.var.actor, page.channels);
      return context.json({
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, work.get(channel.id) ?? []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/activity", requireUser, async (context) => {
    const parsed = parseActivityInput(
      await context.req.json().catch(() => null),
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    const channelId = context.req.param("channelId");
    if (!channelId.trim()) {
      return context.json({ error: "A channel id is required." }, 400);
    }

    try {
      await store.recordActivity(context.var.actor, channelId, parsed.value);
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/busy", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      busy?: unknown;
    } | null;
    if (typeof body?.busy !== "boolean") {
      return context.json({ error: "busy must be true or false" }, 400);
    }
    if (!context.req.param("channelId").trim()) {
      return context.json({ error: "A channel id is required." }, 400);
    }

    try {
      await store.signalChannelBusy(
        context.var.actor,
        context.req.param("channelId"),
        body.busy,
      );
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/pin", requireUser, async (context) => {
    const body = await context.req.json().catch(() => null);
    if (!isChannelInputObject(body)) {
      return context.json({ error: "Pin input must be a JSON object." }, 400);
    }
    const { pinned } = body as { pinned?: unknown };
    if (typeof pinned !== "boolean") {
      return context.json({ error: "Pinned must be true or false." }, 400);
    }

    try {
      await store.setPinned(
        context.var.actor,
        context.req.param("channelId"),
        pinned,
      );
      return context.json({ pinned });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/title", requireUser, async (context) => {
    const parsed = parseTitleInput(await context.req.json().catch(() => null));
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);

    try {
      const summary = await store.rename(
        context.var.actor,
        context.req.param("channelId"),
        parsed.title,
      );
      return context.json({ summary });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.patch("/:channelId", requireUser, async (context) => {
    const raw = await context.req.json().catch(() => null);
    if (!isChannelInputObject(raw)) {
      return context.json({ error: "Send title or pinned to update." }, 400);
    }
    const body = raw as {
      title?: unknown;
      name?: unknown;
      pinned?: unknown;
    };
    const hasTitle = body.title !== undefined || body.name !== undefined;
    const hasPinned = body.pinned !== undefined;
    if (!hasTitle && !hasPinned) {
      return context.json({ error: "Send title or pinned to update." }, 400);
    }

    let parsedTitle: string | null | undefined;
    if (hasTitle) {
      const parsed = parseTitleInput({
        title: body.title !== undefined ? body.title : body.name,
      });
      if (!parsed.ok) return context.json({ error: parsed.error }, 400);
      parsedTitle = parsed.title;
    }

    if (hasPinned && typeof body.pinned !== "boolean") {
      return context.json({ error: "Pinned must be true or false." }, 400);
    }

    const channelId = context.req.param("channelId");
    try {
      const result: { summary?: string | null; pinned?: boolean } = {};
      if (hasTitle) {
        result.summary = await store.rename(
          context.var.actor,
          channelId,
          parsedTitle ?? null,
        );
      }
      if (hasPinned) {
        await store.setPinned(
          context.var.actor,
          channelId,
          body.pinned as boolean,
        );
        result.pinned = body.pinned as boolean;
      }
      return context.json(result);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/read", requireUser, async (context) => {
    try {
      await store.markRead(context.var.actor, context.req.param("channelId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:channelId", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const deleted = await store.softDelete(
        context.var.actor,
        channelId,
        context.req.query("discardFailedStart") === "true",
      );
      if (deleted !== false) await recordDeleted(context, channelId);
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/:channelId", requireUser, async (context) => {
    try {
      const channel = await store.get(
        context.var.actor,
        context.req.param("channelId"),
      );
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      const work = await store.workIn(context.var.actor, [channel]);
      return context.json({
        channel: {
          ...channelDto(channel),
          work: (work.get(channel.id) ?? []).map(channelWorkDto),
        },
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  return routes;
}
