import { randomUUID } from "node:crypto";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
} from "@openbot/shared/action-card";
import { redactSecrets } from "@openbot/shared/run-error";
import { eq } from "drizzle-orm";
import {
  agentProfiles,
  agents,
  type BackgroundAgentRow,
  type BackgroundAgentSessionRow,
  backgroundAgentSessions,
} from "../../db/schema";
import { BgAgentForbiddenError } from "../errors";
import { clipText, type RuntimeCore } from "./types";

type CardContentInput = {
  agentName: string;
  kind: ActionCard["kind"];
  status: ActionCard["status"];
  stopReason: ActionCard["stopReason"];
  headline: string;
  summary: string;
  ctaLabel: string;
  defaultCtaLabel: string;
  safetyFloor?: string;
  recommendation?: string;
  rows?: ActionCard["rows"];
  preview?: ActionCard["preview"];
  icons?: ActionCard["icons"];
};

function sanitizeBackgroundCardRows(
  rows: ActionCard["rows"] | undefined,
): ActionCard["rows"] {
  if (!rows || rows.length === 0) return [];
  return rows.slice(0, ACTION_CARD_LIMITS.rowsMax).map((row) => ({
    key: clipText(row.key, ACTION_CARD_LIMITS.rowKeyMax) || "Detail",
    lead:
      clipText(redactSecrets(row.lead), ACTION_CARD_LIMITS.rowLeadMax) ||
      "See details",
    ...(row.tone ? { tone: row.tone } : {}),
    ...(row.details && row.details.length > 0
      ? {
          details: row.details
            .slice(0, ACTION_CARD_LIMITS.rowDetailsMax)
            .map((detail) => ({
              k:
                clipText(detail.k, ACTION_CARD_LIMITS.rowDetailKeyMax) ||
                "Item",
              v:
                clipText(
                  redactSecrets(detail.v),
                  ACTION_CARD_LIMITS.rowDetailValueMax,
                ) || "-",
              ...(detail.full !== undefined ? { full: detail.full } : {}),
            })),
        }
      : {}),
    ...(row.body?.trim()
      ? {
          body: clipText(
            redactSecrets(row.body),
            ACTION_CARD_LIMITS.rowBodyMax,
          ),
        }
      : {}),
    ...(row.table ? { table: row.table } : {}),
  }));
}

function buildSanitizedCardFields(input: CardContentInput) {
  return {
    kind: input.kind,
    status: input.status,
    stopReason: input.stopReason,
    headline:
      clipText(input.headline, ACTION_CARD_LIMITS.headlineMax) ||
      clipText(`${input.agentName} update`, ACTION_CARD_LIMITS.headlineMax) ||
      "Background agent update",
    summary:
      clipText(redactSecrets(input.summary), ACTION_CARD_LIMITS.summaryMax) ||
      "Review update.",
    ctaLabel:
      clipText(input.ctaLabel, ACTION_CARD_LIMITS.ctaLabelMax) ||
      input.defaultCtaLabel,
    ...(input.safetyFloor?.trim()
      ? {
          safetyFloor: clipText(
            input.safetyFloor,
            ACTION_CARD_LIMITS.safetyFloorMax,
          ),
        }
      : {}),
    ...(input.recommendation?.trim()
      ? {
          recommendation: clipText(
            input.recommendation,
            ACTION_CARD_LIMITS.recommendationMax,
          ),
        }
      : {}),
    rows: sanitizeBackgroundCardRows(input.rows),
    ...(input.preview ? { preview: input.preview } : {}),
    ...(input.icons && input.icons.length > 0
      ? { icons: input.icons.slice(0, ACTION_CARD_LIMITS.iconsMax) }
      : {}),
  };
}

export function createBudgetCardOps(core: RuntimeCore) {
  const { database, actionCards, streamBus, now } = core;

  function publishSessionUpdated(
    session: BackgroundAgentSessionRow,
    agentId: string,
    overrides: Partial<{
      status: BackgroundAgentSessionRow["status"];
      wakeupCount: number;
      totalCostUsdMicros: number;
    }> = {},
    timestamp = now(),
  ) {
    streamBus.publish(session.ownerUserId, {
      type: "session.updated",
      sessionId: session.id,
      backgroundAgentId: agentId,
      botId: session.botId,
      status: overrides.status ?? session.status,
      title: session.title,
      ...(overrides.wakeupCount !== undefined
        ? { wakeupCount: overrides.wakeupCount }
        : {}),
      totalCostUsdMicros:
        overrides.totalCostUsdMicros ?? session.totalCostUsdMicros,
      ts: timestamp.toISOString(),
    });
  }

  async function upsertBackgroundActionCard(input: {
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
    sourceRef: string;
    kind: ActionCard["kind"];
    status: ActionCard["status"];
    stopReason: ActionCard["stopReason"];
    headline: string;
    summary: string;
    ctaLabel: string;
    safetyFloor?: string;
    recommendation?: string;
    rows?: ActionCard["rows"];
    preview?: ActionCard["preview"];
    icons?: ActionCard["icons"];
  }): Promise<ActionCard | null> {
    if (!actionCards) return null;
    const { card, created } = await actionCards.store.upsertCard({
      ownerUserId: input.session.ownerUserId,
      botId: input.session.botId,
      channelId: input.session.originChannelId,
      sourceKind: "background_agent",
      sourceRef: clipText(input.sourceRef, ACTION_CARD_LIMITS.sourceRefMax),
      ...buildSanitizedCardFields({
        ...input,
        agentName: input.agent.name,
        defaultCtaLabel: "Slide to confirm",
      }),
    });

    await database
      .update(backgroundAgentSessions)
      .set({ actionCardId: card.id, updatedAt: now() })
      .where(eq(backgroundAgentSessions.id, input.session.id));

    actionCards.events.publish(input.session.ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });
    return card;
  }

  async function upsertProactiveBackgroundActionCard(input: {
    agent: BackgroundAgentRow;
    sourceRefToken?: string;
    kind:
      | "briefing"
      | "decision"
      | "questions"
      | "approval"
      | "merge"
      | "media";
    status: ActionCard["status"];
    stopReason: ActionCard["stopReason"];
    headline: string;
    summary: string;
    ctaLabel: string;
    safetyFloor?: string;
    recommendation?: string;
    rows?: ActionCard["rows"];
    preview?: ActionCard["preview"];
    icons?: ActionCard["icons"];
  }): Promise<{ card: ActionCard; created: boolean } | null> {
    if (!actionCards) return null;
    if (!input.agent.ownerUserId || !input.agent.defaultBotId) {
      throw new Error(
        "Background Agent is missing ownerUserId or defaultBotId.",
      );
    }

    const ownerUserId = input.agent.ownerUserId;
    const botId = input.agent.defaultBotId;

    const [bot] = await database
      .select({
        id: agents.id,
        type: agents.type,
        ownerUserId: agentProfiles.ownerUserId,
        visibility: agentProfiles.visibility,
        deletedAt: agentProfiles.deletedAt,
      })
      .from(agents)
      .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(eq(agents.id, botId))
      .limit(1);

    if (bot?.type !== "built_in" || bot.deletedAt !== null) {
      throw new BgAgentForbiddenError(
        "The default Bot bound to this Background Agent is unavailable or has been deleted.",
      );
    }
    if (bot.visibility === "private" && bot.ownerUserId !== ownerUserId) {
      throw new BgAgentForbiddenError(
        "The default Bot bound to this Background Agent is not accessible to the owner.",
      );
    }

    let channelId: string | null = null;
    if (core.resolveDirectThread) {
      const direct = await core
        .resolveDirectThread(ownerUserId, botId)
        .catch(() => null);
      if (!direct) {
        throw new BgAgentForbiddenError(
          "Could not resolve the canonical direct conversation for default_bot_id.",
        );
      }
      channelId = direct.channelId;
    }

    const rawToken = input.sourceRefToken?.trim() ?? "";
    const safeToken =
      rawToken.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80) || randomUUID();
    // Security invariant: NEVER allow bg-perm: or bg-session: prefixes on proactive remote cards.
    const forcedSourceRef = clipText(
      `bg-proactive:${input.agent.id}:${safeToken}`,
      ACTION_CARD_LIMITS.sourceRefMax,
    );

    const { card, created } = await actionCards.store.upsertCard({
      ownerUserId,
      botId,
      channelId,
      sourceKind: "background_agent",
      sourceRef: forcedSourceRef,
      ...buildSanitizedCardFields({
        ...input,
        agentName: input.agent.name,
        defaultCtaLabel: "Acknowledge",
      }),
    });

    actionCards.events.publish(ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });

    if (actionCards.notifyPush) {
      try {
        actionCards.notifyPush(card, ownerUserId);
      } catch {
        // Non-blocking: push errors must never fail proactive card delivery.
      }
    }

    return { card, created };
  }

  return {
    upsertBackgroundActionCard,
    upsertProactiveBackgroundActionCard,
    publishSessionUpdated,
  };
}
