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
      className="-mx-3.5 -mt-1.5 mb-1.5 border-b border-border/50 px-2 pb-1.5"
      data-prompt-dock
    >
      {hasError ? (
        <p
          className="px-4 pt-1.5 pb-1 text-[11px] text-destructive"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {goal && onGoalControl ? (
        <div className="px-1">
          <GoalCard
            busy={busy}
            goal={goal}
            onControl={onGoalControl}
            readOnly={readOnly}
          />
        </div>
      ) : null}
      {hasTodos ? (
        <div className="px-1 pb-1">
          <TodoPanel items={todos} />
        </div>
      ) : null}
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
