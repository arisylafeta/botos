import * as Dock from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { brandOrgScope, defineTool, z } from "@openbot/toolkit/tool";
import * as Store from "../../bot-dock/todos-store";
import type { PiRuntimeTool } from "../../runtime/pi-agent";

export const TODO_LIST_TOOL = "todo_list";
export const TODO_LIST_GUIDANCE = `You hold \`${TODO_LIST_TOOL}\` for a persistent task list docked above the composer.
- Pass \`{ todos }\` for multi-step work; \`merge: true\` updates by \`id\`; omit \`todos\` to read.`;

export const todoListInputSchema = z
  .object({
    todos: z
      .array(Dock.TodoMergeItemSchema)
      .max(Dock.BOT_DOCK_LIMITS.maxTodos)
      .optional(),
    merge: z.boolean().optional(),
  })
  .strict();

export type TodoListDeps = {
  readonly store: Store.BotTodosStore;
  readonly botId: string;
  readonly orgId: string;
  readonly userId: string;
  readonly onUpdated?: (event: Dock.TodosUpdatedEvent) => void;
};

type TodoToolOutput =
  | ({ ok: true } & Dock.TodosUpdatedEvent)
  | { ok: false; error: string };

const todoListTool = defineTool<
  typeof todoListInputSchema,
  TodoListDeps,
  TodoToolOutput
>({
  name: "todo_list",
  label: "Manage task checklist",
  toolset: "core",
  deferred: true,
  description: "Read or update this Bot's persistent task checklist.",
  promptSnippet: "Read or update this Bot's persistent task checklist.",
  promptGuidelines: [
    "Pass { todos } to write, { todos, merge: true } to patch by id, or {} to read.",
  ],
  access: "write",
  actionKind: "publishing",
  input: todoListInputSchema,
  async execute(args, ctx) {
    const { store, botId, orgId, userId, onUpdated } = ctx.deps;
    if (args.todos === undefined) {
      const c = await store.getForOwner(userId, botId);
      const details: TodoToolOutput = {
        ok: true,
        botId: c.botId,
        revision: c.revision,
        todos: c.todos,
      };
      return { content: JSON.stringify(details), details };
    }
    try {
      const s = await store.saveForOwner({
        userId,
        orgId,
        botId,
        todos: args.todos,
        merge: args.merge,
      });
      const ev = { botId: s.botId, revision: s.revision, todos: s.todos };
      onUpdated?.(ev);
      ctx.emitCustomEvent?.("todos.updated", ev);
      const details: TodoToolOutput = { ok: true, ...ev };
      return { content: JSON.stringify(details), details };
    } catch (e) {
      const isV = e instanceof Store.TodoValidationError;
      const m = e instanceof Error ? e.message : String(e);
      const details: TodoToolOutput = {
        ok: false,
        error: isV ? e.message : sanitizeRunError(m),
      };
      return { content: JSON.stringify(details), details };
    }
  },
});

export default todoListTool;

export const createTodoListTool = (deps: TodoListDeps): PiRuntimeTool => ({
  name: TODO_LIST_TOOL,
  description: todoListTool.description,
  parameters: Dock.TodoListToolInputSchema,
  execute: async (raw, ex) => {
    const p = Dock.TodoListToolInputSchema.safeParse(raw ?? {});
    if (!p.success) {
      return { ok: false, error: p.error.issues[0]?.message ?? "Bad args." };
    }
    const res = await todoListTool.execute(p.data, {
      scope: brandOrgScope({
        orgId: deps.orgId || "default",
        actorId: deps.userId || "system",
        role: "user",
      }),
      signal: ex?.abortSignal ?? new AbortController().signal,
      deps,
      safeFetch: fetch,
      emitCustomEvent: ex?.emitCustomEvent,
    });
    return res.details ?? { ok: false, error: "Todo update failed." };
  },
});
