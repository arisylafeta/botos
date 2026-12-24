import type {
  BotDockState,
  CreateBotGoalInput,
  GoalSnapshot,
  PatchBotGoalInput,
} from "@openbot/shared/bot-dock";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "@/lib/chat/types";
import { client } from "@/lib/client";

const BOT_DOCK_CSRF_HEADERS: Record<string, string> = {
  [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
};

export async function fetchBotDock(
  botId: string,
  signal?: AbortSignal,
): Promise<BotDockState> {
  const response = await client(`/api/bots/${encodeURIComponent(botId)}/dock`, {
    fallback: "Couldn't load tasks and goal.",
    signal,
  });
  return (await response.json()) as BotDockState;
}

export async function createBotGoal(
  botId: string,
  input: CreateBotGoalInput,
): Promise<{ goal: GoalSnapshot }> {
  const goal = await client<GoalSnapshot>(
    `/api/bots/${encodeURIComponent(botId)}/goal`,
    "goal",
    {
      method: "POST",
      headers: BOT_DOCK_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't start that goal.",
    },
  );
  return { goal };
}

export async function patchBotGoal(
  botId: string,
  input: PatchBotGoalInput,
): Promise<{ goal: GoalSnapshot | null }> {
  const response = await client(`/api/bots/${encodeURIComponent(botId)}/goal`, {
    method: "PATCH",
    headers: BOT_DOCK_CSRF_HEADERS,
    body: input,
    fallback: "Couldn't update that goal.",
  });
  return (await response.json()) as { goal: GoalSnapshot | null };
}
