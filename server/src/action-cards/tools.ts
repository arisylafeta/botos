import {
  ProposeActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { ActionCardEventHub } from "./events";
import type { ActionCardStore } from "./store";

export type ActionCardToolsDeps = {
  store: ActionCardStore;
  events?: ActionCardEventHub;
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
};

function formatToolError(error: unknown): { ok: false; error: string } {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

export function createActionCardTools(
  deps: ActionCardToolsDeps,
): HeadlessTool[] {
  const { store, events, ownerUserId, botId, channelId } = deps;

  return [
    {
      definition: {
        name: "propose_action_card",
        description:
          "Emit a structured, scannable Action Card onto the owner's /board so they can review, approve, or steer your work in seconds without reading a long chat thread. Provide sourceRef to idempotently update the same logical card.",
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
          const card = await store.updateCard(ownerUserId, parsed.data);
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
