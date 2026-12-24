import type { GoalSnapshot, TodoItem } from "@openbot/shared/bot-dock";
import { GoalCard, type GoalControl } from "./goal-card";
import { type QueuedMessageItem, QueueList } from "./queue-list";
import { TodoPanel } from "./todo-panel";
import "./prompt-dock.css";

export interface PromptDockProps {
  goal: GoalSnapshot | null;
  todos: readonly TodoItem[];
  queue?: readonly QueuedMessageItem[];
  busy?: boolean;
  onGoalControl?: GoalControl;
  onSteerQueue?: (id: string) => void | Promise<void>;
  onRemoveQueue?: (id: string) => void;
  readOnly?: boolean;
  error?: string | null;
}

/**
 * Everything the Bot is working toward or has queued docks flat directly above
 * the composer instead of scrolling away in the transcript: Goal, Todos, and Queue/Steer.
 */
export function PromptDock({
  goal,
  todos,
  queue = [],
  busy = false,
  onGoalControl,
  onSteerQueue,
  onRemoveQueue,
  readOnly = false,
  error,
}: PromptDockProps) {
  const showGoal = Boolean(goal && onGoalControl);
  const hasTodos = todos.length > 0;
  const hasQueue = queue.length > 0;
  const hasError = Boolean(error);

  if (!showGoal && !hasTodos && !hasQueue && !hasError) return null;

  return (
    <div
      className="prompt-dock-glass relative z-0 -mb-6 divide-y divide-border/25 rounded-t-[26px] px-1.5 pt-1.5 pb-7"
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
      {hasQueue ? (
        <QueueList
          busy={busy}
          items={queue}
          onRemove={readOnly ? undefined : onRemoveQueue}
          onSteer={readOnly ? undefined : onSteerQueue}
        />
      ) : null}
    </div>
  );
}
