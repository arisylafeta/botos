import {
  type ActionCard,
  ProposeActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { ActionCardEventHub } from "./events";
import type { ChannelPresenceTracker } from "./presence";
import type { ActionCardStore } from "./store";

export type ActionCardPushNotifier = (
  card: ActionCard,
  ownerUserId: string,
) => void;

export const ACTION_CARD_PROMPT_GUIDANCE = [
  "## Action Board (`propose_action_card` & `update_action_card`)",
  '- **Cards are tool-authored only:** Chat replies are never auto-scraped onto `/board`. Call `propose_action_card` yourself whenever you finish a substantial deliverable, research brief, multi-step plan, or need an explicit decision (`kind: "choice"` with `preview.type: "choices"`) or approval.',
  "- **When NOT to call `propose_action_card`:** Quick back-and-forth small talk, clarifying questions, or trivial acknowledgements in live chat.",
  "- **Write crisp, scannable cards:** Use a clean 5–8 word plain-English `headline` and 1–2 sentence `summary` (never paste raw markdown tables or pre-tool narration). Structure `rows` (up to 8) with the cleanest payload per row — `details` (2-column KV grid) for metrics/metadata, `body` (concise prose/bullets) for narrative/tradeoffs, or `table` (<= 6 cols × 10 rows) for comparisons. Omit `ref`, `topic`, and `stage` unless genuinely helpful.",
  "- **Updating in place:** Pass a stable `sourceRef` on `propose_action_card` or call `update_action_card` with `cardId` to refine an existing card instead of creating duplicates.",
].join("\n");

export type ActionCardToolsDeps = {
  store: ActionCardStore;
  events?: ActionCardEventHub;
  presence?: ChannelPresenceTracker;
  notifyPush?: ActionCardPushNotifier;
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
};

function formatToolError(error: unknown): { ok: false; error: string } {
  const raw = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    error: sanitizeRunError(raw),
  };
}

export function createActionCardTools(
  deps: ActionCardToolsDeps,
): HeadlessTool[] {
  const { store, events, presence, notifyPush, ownerUserId, botId, channelId } =
    deps;

  return [
    {
      definition: {
        name: "propose_action_card",
        description:
          "Emit a structured, scannable Action Card onto the owner's /board for deliverables, approvals, multi-step plans, choices, or completed async work. Do NOT use for quick back-and-forth small talk in live chat. Use `rows` with `details` (KV), `body` (short prose), or `table` (comparisons); provide `sourceRef` to idempotently update the same logical card.",
        parameters: z.toJSONSchema(ProposeActionCardInputSchema),
      },
      execute: async (rawArgs) => {
        try {
          const parsed = ProposeActionCardInputSchema.safeParse(rawArgs);
          if (!parsed.success) {
            const issue = parsed.error.issues[0];
            return {
              ok: false,
              error:
                `Invalid action card payload: ${issue?.path.join(".") || "input"} ${issue?.message ?? "validation failed"}`.trim(),
            };
          }
          const { card, created } = await store.upsertCard({
            ...parsed.data,
            ownerUserId,
            botId,
            channelId: channelId ?? null,
            sourceKind: "tool",
          });
          events?.publish(ownerUserId, {
            type: created ? "card.created" : "card.updated",
            card,
          });
          if (
            notifyPush &&
            !presence?.isUserViewingChannel(ownerUserId, card.channelId)
          ) {
            try {
              notifyPush(card, ownerUserId);
            } catch {
              // Non-blocking: push errors must never fail tool execution.
            }
          }
          return { ok: true, created, card };
        } catch (error) {
          return formatToolError(error);
        }
      },
    },
    {
      definition: {
        name: "update_action_card",
        description:
          "Mutate an existing Action Card in place (status, stopReason, stage, headline, summary, rows, preview, verification, or recommendation) while steering or advancing work.",
        parameters: z.toJSONSchema(UpdateActionCardInputSchema),
      },
      execute: async (rawArgs) => {
        try {
          const parsed = UpdateActionCardInputSchema.safeParse(rawArgs);
          if (!parsed.success) {
            const issue = parsed.error.issues[0];
            return {
              ok: false,
              error:
                `Invalid action card update: ${issue?.path.join(".") || "input"} ${issue?.message ?? "validation failed"}`.trim(),
            };
          }
          const card = await store.updateCard(ownerUserId, parsed.data, {
            botId,
            sourceKind: "tool",
          });
          events?.publish(ownerUserId, {
            type: "card.updated",
            card,
          });
          return { ok: true, card };
        } catch (error) {
          return formatToolError(error);
        }
      },
    },
  ];
}
