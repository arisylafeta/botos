import {
  TodoListToolInputSchema,
  type TodosUpdatedEvent,
} from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import {
  type BotTodosStore,
  TodoValidationError,
} from "../bot-dock/todos-store";
import type { PiRuntimeTool } from "./pi-agent";

export const TODO_LIST_TOOL = "todo_list";

export const TODO_LIST_GUIDANCE = `You hold \`${TODO_LIST_TOOL}\` to maintain a persistent, user-visible task list docked above the composer for this Bot.
- Call \`${TODO_LIST_TOOL}\` with \`{ todos }\` for multi-step work (3+ steps) to plan and track progress; pass \`merge: true\` to update specific items by \`id\` (partial updates like \`{ id, status }\` keep existing content/parent), or omit \`todos\` to read the current list.
- Keep exactly one item \`in_progress\` at a time when possible, mark items \`completed\` as soon as they finish, and keep item text concise (use \`"Short title: optional detail"\` format).
- Do NOT create a todo list for single-step questions or casual chat.`;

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
      "Read or update this Bot's persistent task checklist shown above the user's composer. Omit `todos` to read the current list; pass `todos` with `merge: true` to update specific items by `id` (partial fields allowed for existing IDs), or `merge: false` (default) to replace the list.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        todos: {
          type: "array",
          description:
            "Task items to save. Omit to read the current todo list.",
          items: {
            type: "object",
            required: ["id"],
            additionalProperties: false,
            properties: {
              id: { type: "string", description: "Stable short task id." },
              content: {
                type: "string",
                description:
                  "Concise task description (optional on merge:true for existing ids).",
              },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "completed", "cancelled"],
              },
              parent: {
                type: ["string", "null"],
                description:
                  "Optional parent task id for nested subtasks (null clears parent on merge).",
              },
            },
          },
        },
        merge: {
          type: "boolean",
          description:
            "When true, merges `todos` by `id` into the existing list without clobbering omitted fields. When false (default), replaces the full list.",
        },
      },
    },
    execute: async (rawArgs, execution) => {
      const parsed = TodoListToolInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error:
            parsed.error.issues[0]?.message ?? "Invalid todo_list arguments.",
        };
      }

      if (parsed.data.todos === undefined) {
        const current = await deps.store.getForOwner(deps.userId, deps.botId);
        return {
          ok: true,
          botId: current.botId,
          revision: current.revision,
          todos: current.todos,
        };
      }

      try {
        const saved = await deps.store.saveForOwner({
          userId: deps.userId,
          orgId: deps.orgId,
          botId: deps.botId,
          todos: parsed.data.todos,
          merge: parsed.data.merge,
        });
        const eventPayload: TodosUpdatedEvent = {
          botId: saved.botId,
          revision: saved.revision,
          todos: saved.todos,
        };
        deps.onUpdated?.(eventPayload);
        execution?.emitCustomEvent?.("todos.updated", eventPayload);
        return {
          ok: true,
          botId: saved.botId,
          revision: saved.revision,
          todos: saved.todos,
        };
      } catch (error) {
        if (error instanceof TodoValidationError) {
          return { ok: false, error: error.message };
        }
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
