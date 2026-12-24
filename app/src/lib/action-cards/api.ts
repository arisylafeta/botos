import type {
  ActionCard,
  ActionCardStatus,
  ActionCardStopReason,
  AwaySummaryCounts,
  ResolveActionCardInput,
  SteerActionCardInput,
} from "@openbot/shared/action-card";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "@/lib/chat/types";
import { client } from "@/lib/client";

const ACTION_CARD_CSRF_HEADERS: Record<string, string> = {
  [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
};

export interface ActionCardListResponse {
  cards: ActionCard[];
  summary: AwaySummaryCounts;
}

export interface ListActionCardsOptions {
  status?: ActionCardStatus;
  stopReason?: ActionCardStopReason;
  botId?: string;
  includeResolved?: boolean;
  limit?: number;
  signal?: AbortSignal;
}

export interface SteerActionCardResponse {
  cardId: string;
  steerId: string;
  status: string;
}

/** Live SSE endpoint for owner-scoped Action Card updates and steering deltas. */
export function actionCardsStreamUrl(): string {
  return "/api/action-cards/stream";
}

export async function listActionCards(
  options: ListActionCardsOptions = {},
): Promise<ActionCardListResponse> {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.stopReason) params.set("stopReason", options.stopReason);
  if (options.botId) params.set("botId", options.botId);
  if (options.includeResolved) params.set("includeResolved", "true");
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const query = params.toString();

  const response = await client(
    `/api/action-cards${query ? `?${query}` : ""}`,
    {
      fallback: "Couldn't load your Action Board.",
      signal: options.signal,
    },
  );
  return (await response.json()) as ActionCardListResponse;
}

export async function resolveActionCard(
  cardId: string,
  input: ResolveActionCardInput,
): Promise<{ card: ActionCard }> {
  const card = await client<ActionCard>(
    `/api/action-cards/${encodeURIComponent(cardId)}/resolve`,
    "card",
    {
      method: "POST",
      headers: ACTION_CARD_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't update that action card.",
    },
  );
  return { card };
}

export async function steerActionCard(
  cardId: string,
  input: SteerActionCardInput,
): Promise<SteerActionCardResponse> {
  const response = await client(
    `/api/action-cards/${encodeURIComponent(cardId)}/steer`,
    {
      method: "POST",
      headers: ACTION_CARD_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't steer that action card.",
    },
  );
  return (await response.json()) as SteerActionCardResponse;
}
