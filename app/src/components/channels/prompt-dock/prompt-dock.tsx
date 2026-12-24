import type {
  GoalSnapshot,
  SubagentDockItem,
  TodoItem,
} from "@openbot/shared/bot-dock";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { GoalCard, type GoalControl } from "./goal-card";
import { SubagentGroup } from "./subagent-group";
import { TodoPanel } from "./todo-panel";
import "./prompt-dock.css";

export interface PromptDockProps {
  goal: GoalSnapshot | null;
  todos: readonly TodoItem[];
  subagents: readonly SubagentDockItem[];
  busy?: boolean;
  onGoalControl?: GoalControl;
  readOnly?: boolean;
  botId?: string;
  botSeed?: string;
  botAvatarDesign?: BotAvatarDesign | null;
  error?: string | null;
}

/**
 * Everything the Bot is working toward or running on the side docks flat directly above
 * the composer instead of scrolling away in the transcript: Goal, Tasks, and Subagents.
 */
export function PromptDock({
  goal,
  todos,
  subagents,
  busy = false,
  onGoalControl,
  readOnly = false,
  botId,
  botSeed,
  botAvatarDesign,
  error,
}: PromptDockProps) {
  const showGoal = Boolean(goal && onGoalControl);
  const hasTodos = todos.length > 0;
  const hasSubagents = subagents.length > 0;
  const hasError = Boolean(error);

  if (!showGoal && !hasTodos && !hasSubagents && !hasError) return null;

  return (
    <div
      className="relative z-0 -mb-6 divide-y divide-border/35 rounded-t-[26px] border border-b-0 border-border/55 bg-surface/65 px-1 pt-1 pb-7 backdrop-blur-md"
      data-prompt-dock
    >
      {hasError ? (
        <p className="px-3.5 py-1 text-[11px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {goal && onGoalControl ? (
        <GoalCard
          busy={busy}
          goal={goal}
          onControl={onGoalControl}
          readOnly={readOnly}
        />
      ) : null}
      {hasTodos ? <TodoPanel items={todos} /> : null}
      {hasSubagents ? (
        <SubagentGroup
          botAvatarDesign={botAvatarDesign}
          botId={botId}
          botSeed={botSeed}
          items={subagents}
        />
      ) : null}
    </div>
  );
}
