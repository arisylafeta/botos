import type { TodoItem, TodoStatus } from "@openbot/shared/bot-dock";
import { IconCheck, IconChevronRight, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Collapse } from "./shared";

const TITLE_MAX = 64;

/** Split a task into a short title and optional detail: text before the first ": " when short, else the first clause. */
export function splitTodo(content: string): { title: string; detail: string } {
  const text = content.trim();
  const colon = text.indexOf(": ");
  if (colon > 0 && colon <= TITLE_MAX) {
    return {
      title: text.slice(0, colon),
      detail: text.slice(colon + 2).trim(),
    };
  }
  if (text.length <= TITLE_MAX) return { title: text, detail: "" };
  const cut = text.slice(0, TITLE_MAX).replace(/\s+\S*$/, "");
  return { title: `${cut}…`, detail: text };
}

const STATUS_LABEL: Record<TodoStatus, string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Done",
  cancelled: "Cancelled",
};

/** Flat status marks: solid shapes, no rings or shadows. Active breathes (opacity only). */
function Node({ status }: { status: TodoStatus }) {
  const base =
    "relative z-10 mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-full";
  if (status === "completed") {
    return (
      <span
        aria-hidden="true"
        className={cn(base, "bg-[var(--ring)] text-white")}
      >
        <IconCheck className="todo-check size-2.5" stroke={3.5} />
      </span>
    );
  }
  if (status === "cancelled") {
    return (
      <span
        aria-hidden="true"
        className={cn(base, "bg-surface-hover text-muted-foreground")}
      >
        <IconX className="size-2.5" stroke={3.5} />
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span
        aria-hidden="true"
        className={cn(base, "todo-node-active bg-[var(--ring)]")}
      >
        <span className="size-1.5 rounded-full bg-background" />
      </span>
    );
  }
  return <span aria-hidden="true" className={cn(base, "bg-border")} />;
}

export interface TodoPanelProps {
  items: readonly TodoItem[];
}

/** Stepper timeline: segmented progress header, status nodes on a rail, one-line titles that open into detail. */
export function TodoPanel({ items }: TodoPanelProps) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [hideDone, setHideDone] = useState(false);
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);

  if (!items.length) return null;

  // Missing or cyclic parents remain visible as roots, never disappear or recurse forever.
  const roots = items.filter((item) => {
    let parent = item.parent;
    const seen = new Set([item.id]);
    while (parent) {
      if (seen.has(parent)) return true;
      seen.add(parent);
      const node = items.find((candidate) => candidate.id === parent);
      if (!node) return true;
      parent = node.parent;
    }
    return !item.parent;
  });

  const done = items.filter((item) => item.status === "completed").length;
  const isItemOpen = (item: TodoItem, detail: string) =>
    Boolean(detail) && (overrides[item.id] ?? item.status === "in_progress");

  const renderItems = (
    rows: readonly TodoItem[],
    ancestors: readonly string[],
    nested: boolean,
  ) => {
    const shown = rows.filter(
      (item) =>
        !ancestors.includes(item.id) &&
        !(
          hideDone &&
          item.status === "completed" &&
          !items.some(
            (child) => child.parent === item.id && child.status !== "completed",
          )
        ),
    );
    if (!shown.length) return null;
    return (
      <ul className={nested ? "ml-5" : ""}>
        {shown.map((item, index) => {
          const { title, detail } = splitTodo(item.content);
          const expanded = isItemOpen(item, detail);
          const last = index === shown.length - 1;
          const muted =
            item.status === "completed" || item.status === "cancelled";
          return (
            <li
              className="relative pl-6"
              data-status={item.status}
              data-todo-id={item.id}
              key={item.id}
            >
              {!last ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-4 bottom-[-2px] left-[6.5px] w-px",
                    item.status === "completed"
                      ? "bg-[var(--ring)]"
                      : "bg-border",
                  )}
                />
              ) : null}
              <span className="absolute top-1 left-0">
                <Node status={item.status} />
              </span>
              {detail ? (
                <button
                  aria-expanded={expanded}
                  className="group/todo flex w-full min-w-0 cursor-pointer items-start gap-1 rounded py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11 max-md:items-center"
                  onClick={() =>
                    setOverrides((prev) => ({ ...prev, [item.id]: !expanded }))
                  }
                  type="button"
                >
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate font-medium",
                      muted
                        ? "text-muted-foreground line-through decoration-border"
                        : "text-foreground",
                    )}
                  >
                    {title}
                  </span>
                  <IconChevronRight
                    aria-hidden="true"
                    className={cn(
                      "mt-1 size-3 shrink-0 text-muted-foreground opacity-0 transition group-focus-visible/todo:opacity-100 group-hover/todo:opacity-100",
                      expanded && "rotate-90 opacity-100",
                    )}
                    stroke={2}
                  />
                </button>
              ) : (
                <p
                  className={cn(
                    "m-0 py-0.5 font-medium",
                    muted
                      ? "text-muted-foreground line-through decoration-border"
                      : "text-foreground",
                  )}
                >
                  {title}
                </p>
              )}
              <span className="sr-only">{STATUS_LABEL[item.status]}</span>
              {detail ? (
                <Collapse open={expanded}>
                  <p className="m-0 pb-1.5 text-[12px] leading-5 text-muted-foreground">
                    {detail}
                  </p>
                </Collapse>
              ) : null}
              {renderItems(
                items.filter((child) => child.parent === item.id),
                [...ancestors, item.id],
                true,
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  const active = items.find((item) => item.status === "in_progress");
  const expandedPanel = openOverride ?? false;

  return (
    <section
      aria-label="Todos"
      className="todo-panel px-3 py-1 text-[11.5px] leading-4"
      data-open={expandedPanel}
    >
      <header className="flex items-center gap-1.5">
        <button
          aria-expanded={expandedPanel}
          className="relative flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:after:absolute max-md:after:-inset-y-2 max-md:after:inset-x-0 max-md:after:content-['']"
          onClick={() => setOpenOverride(!expandedPanel)}
          type="button"
        >
          <IconChevronRight
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expandedPanel && "rotate-90",
            )}
            stroke={2}
          />
          <span className="shrink-0 font-medium text-[11.5px] text-foreground">
            Todos
          </span>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {done}/{items.length}
          </span>
          {!expandedPanel && active ? (
            <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">
              {splitTodo(active.content).title}
            </span>
          ) : null}
        </button>

        <div
          aria-label="Task progress"
          aria-valuemax={items.length}
          aria-valuemin={0}
          aria-valuenow={done}
          className="flex w-12 shrink-0 gap-0.5"
          role="progressbar"
        >
          {items.map((item) => (
            <span
              className={cn(
                "todo-seg h-1 min-w-1 flex-1 rounded-full",
                item.status === "completed"
                  ? "bg-[var(--ring)]"
                  : item.status === "in_progress"
                    ? "todo-seg-active bg-[var(--ring)]/40"
                    : "bg-border",
              )}
              key={item.id}
            />
          ))}
        </div>

        {expandedPanel && done > 0 ? (
          <button
            className="shrink-0 cursor-pointer rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            onClick={() => setHideDone((value) => !value)}
            type="button"
          >
            {hideDone ? `Show done (${done})` : "Hide done"}
          </button>
        ) : null}
      </header>

      <Collapse open={expandedPanel}>
        <div className="max-h-[40dvh] overflow-y-auto pt-2 pr-1 pb-1">
          {renderItems(roots, [], false)}
        </div>
      </Collapse>
    </section>
  );
}
