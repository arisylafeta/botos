import {
  BOT_DOCK_LIMITS,
  type TodoItem,
  TodoListToolInputSchema,
  type TodosUpdatedEvent,
} from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { botTodos } from "../db/schema/bot-dock";
import type { PiRuntimeTool } from "./pi-agent";

export const TODO_LIST_TOOL = "todo_list";

export const TODO_LIST_GUIDANCE = `You hold \`${TODO_LIST_TOOL}\` to maintain a persistent, user-visible task list docked above the composer for this Bot.
- Call \`${TODO_LIST_TOOL}\` with \`{ todos }\` for multi-step work (3+ steps) to plan and track progress; pass \`merge: true\` to update specific items by \`id\` without re-sending the whole list, or omit \`todos\` to read the current list.
- Keep exactly one item \`in_progress\` at a time when possible, mark items \`completed\` as soon as they finish, and keep item text concise (use \`"Short title: optional detail"\` format).
- Do NOT create a todo list for single-step questions or casual chat.`;

export type BotTodosState = {
  botId: string;
  revision: number;
  todos: TodoItem[];
  updatedAt: string;
};

export type BotTodosStore = {
  getForOwner(userId: string, botId: string): Promise<BotTodosState>;
  saveForOwner(input: {
    userId: string;
    orgId: string;
    botId: string;
    todos: TodoItem[];
    merge?: boolean;
  }): Promise<BotTodosState>;
};

export class TodoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodoValidationError";
  }
}

/**
 * Validates and normalizes a todo list:
 * - Enforces max items (256) and unique IDs (last write wins on duplicates within a batch)
 * - Prevents self-parenting and ancestor cycles via cycle-safe DFS
 * - Drops dangling parent references that do not exist in the resulting list
 */
export function normalizeTodos(
  existing: readonly TodoItem[],
  incoming: readonly TodoItem[],
  merge = false,
): TodoItem[] {
  const byId = new Map<string, TodoItem>();
  if (merge) {
    for (const item of existing) {
      byId.set(item.id, item);
    }
  }
  for (const item of incoming) {
    byId.set(item.id, {
      id: item.id.trim(),
      content: item.content
        .trim()
        .slice(0, BOT_DOCK_LIMITS.maxTodoContentChars),
      status: item.status,
      ...(item.parent?.trim() ? { parent: item.parent.trim() } : {}),
    });
  }

  const list = [...byId.values()];
  if (list.length > BOT_DOCK_LIMITS.maxTodos) {
    throw new TodoValidationError(
      `Todo list exceeds maximum of ${BOT_DOCK_LIMITS.maxTodos} items.`,
    );
  }

  // Detect cycles and strip dangling parents so the UI tree can never infinite-loop.
  const idMap = new Map(list.map((item) => [item.id, item]));
  for (const item of list) {
    if (!item.parent) continue;
    if (item.parent === item.id || !idMap.has(item.parent)) {
      delete item.parent;
      continue;
    }
    const visited = new Set<string>([item.id]);
    let cursor: string | undefined = item.parent;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new TodoValidationError(
          `Todo parent cycle detected involving "${item.id}".`,
        );
      }
      visited.add(cursor);
      cursor = idMap.get(cursor)?.parent;
    }
  }

  return list;
}

/**
 * Hermes active-only compaction fold:
 * Keeps ONLY `pending` and `in_progress` todos, plus any ancestor items needed to preserve
 * parent links for active subtasks. Completed/cancelled leaf items are dropped so post-compaction
 * handoff stays lean and never mutates the cached system prompt.
 */
export function foldActiveTodosForCompaction(
  todos: readonly TodoItem[],
): TodoItem[] {
  const byId = new Map(todos.map((item) => [item.id, item]));
  const keepIds = new Set<string>();

  for (const item of todos) {
    if (item.status === "pending" || item.status === "in_progress") {
      keepIds.add(item.id);
      const seen = new Set<string>([item.id]);
      let parentId = item.parent;
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) break;
        keepIds.add(parent.id);
        parentId = parent.parent;
      }
    }
  }

  return todos.filter((item) => keepIds.has(item.id));
}

/**
 * Formats active todos into a compact handoff note suitable for post-compaction user/handoff messages
 * (never mutating the static system prompt). Returns `""` when no active todos exist.
 */
export function formatActiveTodosHandoff(todos: readonly TodoItem[]): string {
  const active = foldActiveTodosForCompaction(todos);
  if (active.length === 0) return "";
  const lines = active.map((item) => {
    const marker =
      item.status === "in_progress"
        ? "[in_progress]"
        : item.status === "pending"
          ? "[pending]"
          : `[${item.status}]`;
    const indent = item.parent ? "  " : "";
    return `${indent}- ${marker} (${item.id}) ${item.content}`;
  });
  return `[Active Bot Todos]\n${lines.join("\n")}`;
}

export function createBotTodosStore(
  database: Database,
  options: { now?: () => Date } = {},
): BotTodosStore {
  const now = options.now ?? (() => new Date());

  return {
    async getForOwner(userId, botId) {
      const [row] = await database
        .select()
        .from(botTodos)
        .where(and(eq(botTodos.botId, botId), eq(botTodos.userId, userId)))
        .limit(1);
      if (!row) {
        return {
          botId,
          revision: 0,
          todos: [],
          updatedAt: now().toISOString(),
        };
      }
      return {
        botId: row.botId,
        revision: row.revision,
        todos: Array.isArray(row.items) ? row.items : [],
        updatedAt: row.updatedAt.toISOString(),
      };
    },

    async saveForOwner({ userId, orgId, botId, todos, merge }) {
      return database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(botTodos)
          .where(and(eq(botTodos.botId, botId), eq(botTodos.userId, userId)))
          .limit(1);

        const nextTodos = normalizeTodos(
          Array.isArray(existing?.items) ? existing.items : [],
          todos,
          merge,
        );
        const nextRevision = (existing?.revision ?? 0) + 1;
        const timestamp = now();

        const [saved] = await tx
          .insert(botTodos)
          .values({
            botId,
            orgId,
            userId,
            revision: nextRevision,
            items: nextTodos,
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            target: botTodos.botId,
            set: {
              orgId,
              userId,
              revision: nextRevision,
              items: nextTodos,
              updatedAt: timestamp,
            },
          })
          .returning();

        return {
          botId,
          revision: saved?.revision ?? nextRevision,
          todos: Array.isArray(saved?.items) ? saved.items : nextTodos,
          updatedAt: (saved?.updatedAt ?? timestamp).toISOString(),
        };
      });
    },
  };
}

export function createInMemoryBotTodosStore(
  options: { now?: () => Date } = {},
): BotTodosStore {
  const now = options.now ?? (() => new Date());
  const rows = new Map<string, { userId: string; state: BotTodosState }>();

  return {
    async getForOwner(userId, botId) {
      const entry = rows.get(botId);
      if (!entry || entry.userId !== userId) {
        return {
          botId,
          revision: 0,
          todos: [],
          updatedAt: now().toISOString(),
        };
      }
      return structuredClone(entry.state);
    },

    async saveForOwner({ userId, botId, todos, merge }) {
      const existing = rows.get(botId);
      const base =
        existing && existing.userId === userId ? existing.state : null;
      const nextTodos = normalizeTodos(base?.todos ?? [], todos, merge);
      const nextState: BotTodosState = {
        botId,
        revision: (base?.revision ?? 0) + 1,
        todos: nextTodos,
        updatedAt: now().toISOString(),
      };
      rows.set(botId, { userId, state: nextState });
      return structuredClone(nextState);
    },
  };
}

export function createTodoListTool(deps: {
  store: BotTodosStore;
  botId: string;
  orgId: string;
  userId: string;
  onUpdated?: (event: TodosUpdatedEvent) => void;
}): PiRuntimeTool {
  return {
    name: TODO_LIST_TOOL,
    description:
      "Read or update this Bot's persistent task list (docked above the composer). Pass `{ todos, merge? }` to write or merge tasks by `id`, or `{}` to read the current list.",
    parameters: TodoListToolInputSchema,
    execute: async (rawArgs, execution) => {
      try {
        const parsed = TodoListToolInputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          return {
            ok: false,
            error:
              `Invalid todo_list input: ${issue?.path.join(".") || "input"} ${issue?.message ?? "validation failed"}`.trim(),
          };
        }

        if (parsed.data.todos === undefined) {
          const current = await deps.store.getForOwner(deps.userId, deps.botId);
          return {
            ok: true,
            revision: current.revision,
            todos: current.todos,
          };
        }

        const saved = await deps.store.saveForOwner({
          userId: deps.userId,
          orgId: deps.orgId,
          botId: deps.botId,
          todos: parsed.data.todos,
          merge: parsed.data.merge,
        });

        const payload: TodosUpdatedEvent = {
          botId: deps.botId,
          revision: saved.revision,
          todos: saved.todos,
        };
        try {
          deps.onUpdated?.(payload);
          execution?.emitCustomEvent?.("todos.updated", payload);
        } catch {
          // Never fail tool execution on live telemetry errors.
        }

        return {
          ok: true,
          revision: saved.revision,
          todos: saved.todos,
        };
      } catch (error) {
        return {
          ok: false,
          error: sanitizeRunError(
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    },
  };
}
