import * as Dock from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import * as Store from "../bot-dock/todos-store";
import type { PiRuntimeTool } from "./pi-agent";

export const TODO_LIST_TOOL = "todo_list";
export const TODO_LIST_GUIDANCE = `You hold \`${TODO_LIST_TOOL}\` for a persistent task list docked above the composer.
- Pass \`{ todos }\` for multi-step work; \`merge: true\` updates by \`id\`; omit \`todos\` to read.`;

export function createTodoListTool(d: {
  store: Store.BotTodosStore;
  botId: string;
  orgId: string;
  userId: string;
  onUpdated?: (e: Dock.TodosUpdatedEvent) => void;
}): PiRuntimeTool {
  const { store, botId, orgId, userId, onUpdated } = d;
  return {
    name: TODO_LIST_TOOL,
    description: "Read or update this Bot's persistent task checklist.",
    parameters: Dock.TodoListToolInputSchema,
    execute: async (raw, ex) => {
      const p = Dock.TodoListToolInputSchema.safeParse(raw ?? {});
      if (!p.success)
        return { ok: false, error: p.error.issues[0]?.message ?? "Bad args." };
      const { todos, merge } = p.data;
      if (todos === undefined) {
        const c = await store.getForOwner(userId, botId);
        return {
          ok: true,
          botId: c.botId,
          revision: c.revision,
          todos: c.todos,
        };
      }
      try {
        const s = await store.saveForOwner({
          userId,
          orgId,
          botId,
          todos,
          merge,
        });
        const ev = { botId: s.botId, revision: s.revision, todos: s.todos };
        onUpdated?.(ev);
        ex?.emitCustomEvent?.("todos.updated", ev);
        return { ok: true, ...ev };
      } catch (e) {
        const isV = e instanceof Store.TodoValidationError;
        const m = e instanceof Error ? e.message : String(e);
        return { ok: false, error: isV ? e.message : sanitizeRunError(m) };
      }
    },
  };
}
