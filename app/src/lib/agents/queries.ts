import { queryOptions } from "@tanstack/react-query";
import {
  getBot,
  getBotHandoff,
  listBots,
  updateBotAvatar,
} from "@/lib/api/generated/bots/bots";
import type {
  Bot,
  BotHandoff,
  BotVisibility,
  ListBotsScope,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import {
  type BotAvatarDesign,
  completeLegacyBotAvatarMigration,
  syncBotAvatarsFromServer,
} from "@/lib/settings/bot-avatars";

export type AgentVisibility = BotVisibility;

/**
 * A coworker as the browser sees it: the `Bot` of api/openapi.yaml, generated from the spec.
 *
 * `canManage`, `mine`, `systemOwned` and the isolation fields are server-decided facts; components
 * render from the returned flags rather than recomputing ownership rules. What each field means is
 * written once, in the spec.
 */
export type AgentProfile = Bot;

/**
 * Whether this is an agent shared with you: made public by somebody else, not your own.
 *
 * Written once so every list of "shared with you" — the home screen's carousel among them — filters
 * through this rule rather than a copy of it.
 */
export function isSharedWithYou(agent: AgentProfile): boolean {
  return !agent.mine && agent.visibility === "public";
}

export const agentKeys = {
  all: ["agents"] as const,
  /** A person's own list keeps the key it always had; Admin's list of every Bot has its own. */
  list: (hidden = false, scope: ListBotsScope = "caller") =>
    scope === "caller"
      ? (["agents", "list", { hidden }] as const)
      : (["agents", "list", { hidden, scope }] as const),
  detail: (agentId: string) => ["agents", "detail", agentId] as const,
  botRouteDetail: (agentId: string) =>
    ["agents", "bot-route-detail", agentId] as const,
  handoff: (agentId: string) => ["agents", "handoff", agentId] as const,
};

/**
 * Which Bots one Bot may hand work to, and whether this OpenBot lets it: the `BotHandoff` of
 * api/openapi.yaml.
 *
 * `enabled` is separate from the grants because the two fail differently: with it false, a grant
 * is a row nothing will ever read, so the screen says so instead of offering a switch wired to
 * nothing.
 * `grantable` false means every grant would be refused, and the screen says that once instead of
 * letting each switch bounce with the same message.
 */
export type HandoffGrants = BotHandoff;

/**
 * Every Bot in the list, page by page.
 *
 * The API pages every list (`cursor`, `limit`, `nextCursor`), and every screen here wants the whole
 * roster, so this reads to the end. A server that hands back the cursor it was given is a server
 * that would never end the list, so a repeated cursor ends it too.
 */
function migrateLegacyBotAvatar(
  bot: AgentProfile,
  avatarDesign: BotAvatarDesign,
): void {
  void updateBotAvatar(
    organizationId(),
    bot.id,
    { avatarDesign, onlyIfUnset: true },
    { "Idempotency-Key": idempotencyKey() },
  )
    .then((response) => {
      completeLegacyBotAvatarMigration(bot.id, "succeeded");
      syncBotAvatarsFromServer([response.bot]);
    })
    .catch((error: unknown) => {
      const permanent =
        error instanceof ClientError &&
        error.status >= 400 &&
        error.status < 500;
      completeLegacyBotAvatarMigration(
        bot.id,
        permanent ? "rejected" : "retryable",
      );
    });
}

async function everyBot(
  hidden: boolean,
  scope: ListBotsScope,
): Promise<AgentProfile[]> {
  const bots: AgentProfile[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listBots(
      organizationId(),
      {
        ...(hidden ? { hidden } : {}),
        ...(scope === "caller" ? {} : { scope }),
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      { fallback: "Couldn't load your Bots." },
    );
    bots.push(...page.bots);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  syncBotAvatarsFromServer(bots, migrateLegacyBotAvatar);
  return bots;
}

/**
 * The Bots a screen lists. `scope` is `caller` everywhere a person sees, picks or talks to a Bot,
 * and `organization` on Admin's screens only (`useBotListScope`, lib/agents/list-scope.tsx).
 */
export function agentListQueryOptions(
  hidden = false,
  scope: ListBotsScope = "caller",
) {
  return queryOptions({
    queryKey: agentKeys.list(hidden, scope),
    queryFn: (): Promise<AgentProfile[]> => everyBot(hidden, scope),
    // Refetch when returning to an already-open tab/PWA so avatar & profile changes made on
    // another device sync automatically once stale.
    refetchOnWindowFocus: true,
  });
}

export function agentQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: agentKeys.detail(agentId),
    queryFn: async (): Promise<AgentProfile> => {
      const { bot } = await getBot(organizationId(), agentId, {
        fallback: "Couldn't load this Bot.",
      });
      syncBotAvatarsFromServer([bot], migrateLegacyBotAvatar);
      return bot;
    },
    refetchOnWindowFocus: true,
  });
}

/**
 * Whether a Bot is, right now, not one this person can use: the read of it answers "not found".
 *
 * A verdict about this moment, asked when a message to the Bot was refused, so it is not cached and
 * it fails closed: only the API's own 404 says the Bot is gone. A read that could not be made, or a
 * server that broke, says nothing about the Bot, and answers false.
 */
export async function botNoLongerUsable(agentId: string): Promise<boolean> {
  try {
    await getBot(organizationId(), agentId);
    return false;
  } catch (error) {
    return error instanceof ClientError && error.status === 404;
  }
}

export function agentHandoffQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: agentKeys.handoff(agentId),
    queryFn: (): Promise<HandoffGrants> =>
      getBotHandoff(organizationId(), agentId, {
        fallback: "Could not load which Bots this one may ask",
      }),
  });
}
