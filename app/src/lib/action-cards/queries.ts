import type {
  ActionCard,
  ResolveActionCardInput,
  SteerActionCardInput,
} from "@openbot/shared/action-card";
import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ActionCardListResponse,
  type ListActionCardsOptions,
  listActionCards,
  resolveActionCard,
  steerActionCard,
} from "./api";

export const actionCardKeys = {
  all: ["action-cards"] as const,
  list: (options: Omit<ListActionCardsOptions, "signal"> = {}) =>
    [...actionCardKeys.all, "list", options] as const,
};

export function actionCardsQueryOptions(
  options: Omit<ListActionCardsOptions, "signal"> = {},
) {
  return queryOptions({
    queryKey: actionCardKeys.list(options),
    queryFn: ({ signal }) => listActionCards({ ...options, signal }),
    staleTime: 10_000,
  });
}

export function upsertCardInList(
  current: ActionCardListResponse | undefined,
  card: ActionCard,
): ActionCardListResponse | undefined {
  if (!current) return current;
  const idx = current.cards.findIndex((c) => c.id === card.id);
  const nextCards =
    idx === -1
      ? [card, ...current.cards]
      : current.cards.map((c) => (c.id === card.id ? card : c));
  return {
    ...current,
    cards: nextCards,
  };
}

export function removeCardFromList(
  current: ActionCardListResponse | undefined,
  cardId: string,
): ActionCardListResponse | undefined {
  if (!current) return current;
  if (!current.cards.some((c) => c.id === cardId)) return current;
  return {
    ...current,
    cards: current.cards.filter((c) => c.id !== cardId),
  };
}

export function useResolveActionCard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      cardId,
      input,
    }: {
      cardId: string;
      input: ResolveActionCardInput;
    }) => resolveActionCard(cardId, input),
    onSuccess: ({ card }) => {
      queryClient.setQueriesData<ActionCardListResponse>(
        { queryKey: actionCardKeys.all },
        (prev) => upsertCardInList(prev, card),
      );
      void queryClient.invalidateQueries({ queryKey: actionCardKeys.all });
    },
  });
}

export function useSteerActionCard() {
  return useMutation({
    mutationFn: ({
      cardId,
      input,
    }: {
      cardId: string;
      input: SteerActionCardInput;
    }) => steerActionCard(cardId, input),
  });
}
