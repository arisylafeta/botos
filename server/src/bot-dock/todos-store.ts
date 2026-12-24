import {
  BOT_DOCK_LIMITS,
  type TodoItem,
  type TodoMergeItem,
} from "@openbot/shared/bot-dock";
import { redactSecrets } from "@openbot/shared/run-error";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { botTodos } from "../db/schema/bot-dock";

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
    todos: TodoMergeItem[];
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
 * - Supports partial item updates on `merge: true` without clobbering untouched fields
 * - Redacts accidental secrets in `content`
 * - Prevents self-parenting and ancestor cycles via cycle-safe DFS
 * - Drops dangling parent references that do not exist in the resulting list
 */
export function normalizeTodos(
  existing: readonly TodoItem[],
  incoming: readonly TodoMergeItem[],
  merge = false,
): TodoItem[] {
  const byId = new Map<string, TodoItem>();
  if (merge) {
    for (const item of existing) {
      byId.set(item.id, { ...item });
    }
  }

  for (const raw of incoming) {
    const id = raw.id.trim();
    if (!id) {
      throw new TodoValidationError("Todo item id must be non-empty.");
    }
    const prev = merge ? byId.get(id) : undefined;
    const rawContent =
      raw.content !== undefined ? raw.content.trim() : (prev?.content ?? "");
    if (!rawContent) {
      throw new TodoValidationError(
        `Todo item "${id}" requires non-empty content.`,
      );
    }
    const safeContent = redactSecrets(rawContent)
      .trim()
      .slice(0, BOT_DOCK_LIMITS.maxTodoContentChars);
    const status = raw.status ?? prev?.status ?? "pending";
    const nextParent =
      raw.parent === null
        ? undefined
        : raw.parent !== undefined
          ? raw.parent.trim() || undefined
          : prev?.parent;

    byId.set(id, {
      id,
      content: safeContent,
      status,
      ...(nextParent ? { parent: nextParent } : {}),
    });
  }

  const list = [...byId.values()];
  if (list.length > BOT_DOCK_LIMITS.maxTodos) {
    throw new TodoValidationError(
      `Todo list exceeds maximum of ${BOT_DOCK_LIMITS.maxTodos} items.`,
    );
  }

  // Detect cycles and strip self/dangling parents so the UI tree can never infinite-loop.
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
        .where(and(eq(botTodos.userId, userId), eq(botTodos.botId, botId)))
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
        todos: Array.isArray(row.todos) ? row.todos : [],
        updatedAt: row.updatedAt.toISOString(),
      };
    },

    async saveForOwner(input) {
      return database.transaction(async (tx) => {
        // Serialize concurrent todo writes per (userId, botId) so merge + revision stay atomic.
        const lockKey = `bot_todos:${input.userId}:${input.botId}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`,
        );

        const [existingRow] = await tx
          .select()
          .from(botTodos)
          .where(
            and(
              eq(botTodos.userId, input.userId),
              eq(botTodos.botId, input.botId),
            ),
          )
          .limit(1);

        const currentTodos = Array.isArray(existingRow?.todos)
          ? existingRow.todos
          : [];
        const normalized = normalizeTodos(
          currentTodos,
          input.todos,
          input.merge === true,
        );
        const nextRevision = (existingRow?.revision ?? 0) + 1;
        const timestamp = now();

        const [saved] = await tx
          .insert(botTodos)
          .values({
            userId: input.userId,
            botId: input.botId,
            orgId: input.orgId,
            todos: normalized,
            revision: nextRevision,
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            target: [botTodos.userId, botTodos.botId],
            set: {
              orgId: input.orgId,
              todos: normalized,
              revision: nextRevision,
              updatedAt: timestamp,
            },
          })
          .returning();

        return {
          botId: saved?.botId ?? input.botId,
          revision: saved?.revision ?? nextRevision,
          todos: Array.isArray(saved?.todos) ? saved.todos : normalized,
          updatedAt: (saved?.updatedAt ?? timestamp).toISOString(),
        };
      });
    },
  };
}
