import {
  BOT_DOCK_LIMITS,
  type BotDockState,
  type CreateBotGoalInput,
  type GoalControlAction,
  type GoalSnapshot,
  GoalSnapshotSchema,
  type PatchBotGoalInput,
  type SubagentDockItem,
  SubagentDockItemSchema,
  type TodoItem,
  TodosUpdatedEventSchema,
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

export type ParsedDockDataPart =
  | {
      kind: "todos";
      botId: string;
      revision: number;
      todos: TodoItem[];
    }
  | {
      kind: "goal";
      botId?: string;
      goal: GoalSnapshot | null;
    }
  | {
      kind: "subagent";
      item: SubagentDockItem;
    };

/** Validate transient `data-*` SSE parts via Zod schemas so malformed payloads never crash the UI. */
export function parseBotDockDataPart(part: {
  type: string;
  data?: unknown;
}): ParsedDockDataPart | null {
  if (part.type === "data-todos.updated") {
    const parsed = TodosUpdatedEventSchema.safeParse(part.data);
    if (!parsed.success) return null;
    return {
      kind: "todos",
      botId: parsed.data.botId,
      revision: parsed.data.revision,
      todos: parsed.data.todos,
    };
  }

  if (part.type === "data-goal.updated") {
    if (
      !part.data ||
      typeof part.data !== "object" ||
      Array.isArray(part.data)
    ) {
      return null;
    }
    const record = part.data as Record<string, unknown>;
    if (!("goal" in record)) return null;
    if (record.botId !== undefined && typeof record.botId !== "string") {
      return null;
    }
    const parsedGoal = GoalSnapshotSchema.nullable().safeParse(record.goal);
    if (!parsedGoal.success) return null;
    return {
      kind: "goal",
      botId: typeof record.botId === "string" ? record.botId : undefined,
      goal: parsedGoal.data,
    };
  }

  if (
    part.type === "data-subagent.start" ||
    part.type === "data-subagent.progress" ||
    part.type === "data-subagent.complete"
  ) {
    const parsed = SubagentDockItemSchema.safeParse(part.data);
    if (!parsed.success) return null;
    return { kind: "subagent", item: parsed.data };
  }

  return null;
}

export type SlashGoalCommand =
  | { matched: false }
  | { matched: true; kind: "error"; message: string }
  | {
      matched: true;
      kind: "control";
      action: "goal.pause" | "goal.resume" | "goal.clear" | "goal.unwait";
    }
  | { matched: true; kind: "create"; title: string };

const SLASH_GOAL_CONTROL_MAP: Record<
  string,
  "goal.pause" | "goal.resume" | "goal.clear" | "goal.unwait"
> = {
  pause: "goal.pause",
  resume: "goal.resume",
  clear: "goal.clear",
  unwait: "goal.unwait",
};

/** Parse `/goal <title>` and `/goal pause|resume|clear|unwait` slash commands with title length validation. */
export function parseSlashGoalCommand(rawText: string): SlashGoalCommand {
  const trimmed = rawText.trim();
  const match = trimmed.match(/^\/goal(?:\s+([\s\S]*))?$/i);
  if (!match) return { matched: false };

  const arg = (match[1] ?? "").trim();
  if (!arg) {
    return {
      matched: true,
      kind: "error",
      message: "Usage: /goal <title> or /goal pause|resume|clear|unwait",
    };
  }

  const controlAction = SLASH_GOAL_CONTROL_MAP[arg.toLowerCase()];
  if (controlAction) {
    return { matched: true, kind: "control", action: controlAction };
  }

  if (arg.length > BOT_DOCK_LIMITS.maxGoalTitleChars) {
    return {
      matched: true,
      kind: "error",
      message: `Goal title must be at most ${BOT_DOCK_LIMITS.maxGoalTitleChars} characters.`,
    };
  }

  return { matched: true, kind: "create", title: arg };
}

/** Mark any still-queued or still-running subagents as interrupted when a stream ends or aborts. */
export function markNonTerminalSubagentsInterrupted(
  current: readonly SubagentDockItem[],
  now = Date.now(),
): SubagentDockItem[] {
  let changed = false;
  const next = current.map((item) => {
    if (item.status === "queued" || item.status === "running") {
      changed = true;
      return { ...item, status: "interrupted" as const, updatedAt: now };
    }
    return item;
  });
  return changed ? next : (current as SubagentDockItem[]);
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
    mutationFn: ({
      targetBotId,
      input,
    }: {
      targetBotId: string;
      input: CreateBotGoalInput;
    }) => createBotGoal(targetBotId, input),
    onSuccess: ({ goal }, { targetBotId }) => {
      queryClient.setQueryData<BotDockState>(
        botDockKeys.bot(targetBotId),
        (prev) => ({
          botId: targetBotId,
          goal,
          todos: prev?.todos ?? [],
          revision: prev?.revision ?? 0,
        }),
      );
    },
  });

  const patchGoalMutation = useMutation({
    mutationFn: ({
      targetBotId,
      input,
    }: {
      targetBotId: string;
      input: PatchBotGoalInput;
    }) => patchBotGoal(targetBotId, input),
    onSuccess: ({ goal }, { targetBotId }) => {
      queryClient.setQueryData<BotDockState>(
        botDockKeys.bot(targetBotId),
        (prev) => ({
          botId: targetBotId,
          goal: goal && goal.status !== "cleared" ? goal : null,
          todos: prev?.todos ?? [],
          revision: prev?.revision ?? 0,
        }),
      );
    },
  });

  const createGoal = useCallback(
    async (input: CreateBotGoalInput) => {
      const targetBotId = botId;
      if (!targetBotId) throw new Error("No Bot selected.");
      return createGoalMutation.mutateAsync({ targetBotId, input });
    },
    [botId, createGoalMutation],
  );

  const controlGoal = useCallback(
    async (
      action: GoalControlAction,
      args?: { text?: string; index?: number },
    ) => {
      const targetBotId = botId;
      if (!targetBotId) throw new Error("No Bot selected.");
      if (action === "subgoal.add") {
        const text = args?.text?.trim();
        if (!text) return;
        return patchGoalMutation.mutateAsync({
          targetBotId,
          input: { action, text },
        });
      }
      if (action === "subgoal.remove") {
        const index = args?.index ?? 0;
        return patchGoalMutation.mutateAsync({
          targetBotId,
          input: { action, index },
        });
      }
      return patchGoalMutation.mutateAsync({ targetBotId, input: { action } });
    },
    [botId, patchGoalMutation],
  );

  const handleSlashGoal = useCallback(
    async (
      rawText: string,
    ): Promise<{ handled: boolean; sendText?: string }> => {
      const parsed = parseSlashGoalCommand(rawText);
      if (!parsed.matched) return { handled: false };
      if (parsed.kind === "error") {
        throw new Error(parsed.message);
      }
      if (parsed.kind === "control") {
        await controlGoal(parsed.action);
        return { handled: true };
      }
      await createGoal({
        title: parsed.title,
        maxTurns: BOT_DOCK_LIMITS.defaultGoalTurns,
      });
      return {
        handled: true,
        sendText: `Standing goal active: ${parsed.title}\n\nStart working on this goal immediately (use todo_list to track steps and delegate_subagent for parallel work if helpful; do not call create_goal for recurring routines).`,
      };
    },
    [controlGoal, createGoal],
  );

  const onTurnStart = useCallback(() => {
    setSubagents([]);
  }, []);

  const onStreamEnd = useCallback(() => {
    setSubagents((prev) => markNonTerminalSubagentsInterrupted(prev));
  }, []);

  const handleDataPart = useCallback(
    (part: { type: string; data?: unknown }) => {
      if (!botId) return;
      const parsed = parseBotDockDataPart(part);
      if (!parsed) return;

      if (parsed.kind === "todos") {
        if (parsed.botId !== botId) return;
        queryClient.setQueryData<BotDockState>(
          botDockKeys.bot(botId),
          (prev) => {
            if (prev && parsed.revision < prev.revision) return prev;
            return {
              botId,
              goal: prev?.goal ?? null,
              todos: parsed.todos,
              revision: parsed.revision,
            };
          },
        );
        return;
      }

      if (parsed.kind === "goal") {
        if (parsed.botId && parsed.botId !== botId) return;
        const nextGoal =
          parsed.goal && parsed.goal.status !== "cleared" ? parsed.goal : null;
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

      setSubagents((prev) => upsertSubagent(prev, parsed.item));
    },
    [botId, queryClient],
  );

  const goal =
    dockQuery.data?.goal && dockQuery.data.goal.status !== "cleared"
      ? dockQuery.data.goal
      : null;
  const todos = dockQuery.data?.todos ?? [];
  const dockError = dockQuery.error
    ? dockQuery.error instanceof Error
      ? dockQuery.error.message
      : "Could not load Bot dock state."
    : null;

  return {
    goal,
    todos,
    subagents,
    dockError,
    createGoal,
    controlGoal,
    handleSlashGoal,
    handleDataPart,
    onTurnStart,
    onStreamEnd,
  };
}
