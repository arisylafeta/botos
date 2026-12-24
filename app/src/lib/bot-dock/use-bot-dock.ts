import type {
  BotDockState,
  CreateBotGoalInput,
  GoalControlAction,
  GoalSnapshot,
  PatchBotGoalInput,
  SubagentDockItem,
  TodoItem,
} from "@openbot/shared/bot-dock";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { createBotGoal, fetchBotDock, patchBotGoal } from "./api";

export const botDockKeys = {
  all: ["bot-dock"] as const,
  bot: (botId: string) => [...botDockKeys.all, botId] as const,
};

export function botDockQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botDockKeys.bot(botId),
    queryFn: ({ signal }) => fetchBotDock(botId, signal),
    staleTime: 10_000,
    enabled: Boolean(botId),
  });
}

function upsertSubagent(
  current: readonly SubagentDockItem[],
  incoming: SubagentDockItem,
): SubagentDockItem[] {
  const idx = current.findIndex(
    (item) =>
      item.id === incoming.id || item.toolCallId === incoming.toolCallId,
  );
  if (idx === -1) return [...current, incoming];
  const prev = current[idx];
  const merged: SubagentDockItem = {
    ...prev,
    ...incoming,
    activity:
      incoming.activity.length > 0 ? incoming.activity : (prev?.activity ?? []),
    outputTail:
      incoming.outputTail.length > 0
        ? incoming.outputTail
        : (prev?.outputTail ?? []),
  };
  return current.map((item, i) => (i === idx ? merged : item));
}

export function useBotDock(botId: string | undefined) {
  const queryClient = useQueryClient();
  const [subagents, setSubagents] = useState<SubagentDockItem[]>([]);

  // Reset transient live subagent list when switching Bots.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset transient subagents on bot switch
  useEffect(() => {
    setSubagents([]);
  }, [botId]);

  const dockQuery = useQuery({
    ...botDockQueryOptions(botId ?? ""),
    enabled: Boolean(botId),
  });

  const createGoalMutation = useMutation({
    mutationFn: (input: CreateBotGoalInput) => {
      if (!botId) throw new Error("No Bot selected.");
      return createBotGoal(botId, input);
    },
    onSuccess: ({ goal }) => {
      if (!botId) return;
      queryClient.setQueryData<BotDockState>(
        botDockKeys.bot(botId),
        (prev) => ({
          botId,
          goal,
          todos: prev?.todos ?? [],
          revision: prev?.revision ?? 0,
        }),
      );
    },
  });

  const patchGoalMutation = useMutation({
    mutationFn: (input: PatchBotGoalInput) => {
      if (!botId) throw new Error("No Bot selected.");
      return patchBotGoal(botId, input);
    },
    onSuccess: ({ goal }) => {
      if (!botId) return;
      queryClient.setQueryData<BotDockState>(
        botDockKeys.bot(botId),
        (prev) => ({
          botId,
          goal: goal && goal.status !== "cleared" ? goal : null,
          todos: prev?.todos ?? [],
          revision: prev?.revision ?? 0,
        }),
      );
    },
  });

  const controlGoal = useCallback(
    async (
      action: GoalControlAction,
      args?: { text?: string; index?: number },
    ) => {
      if (!botId) return;
      if (action === "subgoal.add") {
        const text = args?.text?.trim();
        if (!text) return;
        return patchGoalMutation.mutateAsync({ action, text });
      }
      if (action === "subgoal.remove") {
        const index = args?.index ?? 0;
        return patchGoalMutation.mutateAsync({ action, index });
      }
      return patchGoalMutation.mutateAsync({ action });
    },
    [botId, patchGoalMutation],
  );

  const handleDataPart = useCallback(
    (part: { type: string; data?: unknown }) => {
      if (!botId) return;

      if (part.type === "data-todos.updated" && part.data) {
        const payload = part.data as {
          botId?: string;
          revision?: number;
          todos?: TodoItem[];
        };
        if (payload.botId && payload.botId !== botId) return;
        if (!Array.isArray(payload.todos)) return;
        const nextRev =
          typeof payload.revision === "number" ? payload.revision : 0;
        queryClient.setQueryData<BotDockState>(
          botDockKeys.bot(botId),
          (prev) => {
            if (prev && nextRev < prev.revision) return prev;
            return {
              botId,
              goal: prev?.goal ?? null,
              todos: payload.todos ?? [],
              revision: nextRev,
            };
          },
        );
        return;
      }

      if (part.type === "data-goal.updated" && part.data) {
        const payload = part.data as {
          botId?: string;
          goal?: GoalSnapshot | null;
        };
        if (payload.botId && payload.botId !== botId) return;
        const nextGoal =
          payload.goal && payload.goal.status !== "cleared"
            ? payload.goal
            : null;
        queryClient.setQueryData<BotDockState>(
          botDockKeys.bot(botId),
          (prev) => ({
            botId,
            goal: nextGoal,
            todos: prev?.todos ?? [],
            revision: prev?.revision ?? 0,
          }),
        );
        return;
      }

      if (
        (part.type === "data-subagent.start" ||
          part.type === "data-subagent.progress" ||
          part.type === "data-subagent.complete") &&
        part.data &&
        typeof part.data === "object"
      ) {
        const item = part.data as SubagentDockItem;
        if (
          typeof item.id === "string" &&
          typeof item.toolCallId === "string"
        ) {
          setSubagents((prev) => upsertSubagent(prev, item));
        }
      }
    },
    [botId, queryClient],
  );

  const goal =
    dockQuery.data?.goal && dockQuery.data.goal.status !== "cleared"
      ? dockQuery.data.goal
      : null;
  const todos = dockQuery.data?.todos ?? [];

  return {
    goal,
    todos,
    subagents,
    createGoal: createGoalMutation.mutateAsync,
    controlGoal,
    handleDataPart,
  };
}
