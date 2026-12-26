import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../../auth/guards";
import type { TaskResponse, TasksResponse } from "../contracts";
import type { TaskRunner } from "./runner";
import { TaskNotFoundError, TaskRefusedError, type TaskStore } from "./store";

/** `/api/tasks`: owner-scoped task status listing and actions (`resolve`, `reopen`, `again`). */
export function createTaskRoutes(
  store: TaskStore,
  runner: Pick<TaskRunner, "again">,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser, bodyLimit({ maxSize: 8_192 }));
  routes.onError((error, context) => {
    if (error instanceof TaskNotFoundError)
      return context.json({ error: error.message }, 404);
    if (error instanceof TaskRefusedError)
      return context.json({ error: error.message }, 409);
    console.error(
      JSON.stringify({
        type: "tasks-route-error",
        error: error.name,
        context: { route: context.req.path },
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json({ error: "Couldn't load your tasks. Try again." }, 503);
  });
  routes.get("/", async (context) =>
    context.json<TasksResponse>({
      tasks: await store.list(context.var.actor.id),
    }),
  );
  routes.get("/:id", async (context) =>
    context.json<TaskResponse>({
      task: await store.get(context.var.actor.id, context.req.param("id")),
    }),
  );
  routes.post("/:id/resolve", async (context) =>
    context.json<TaskResponse>({
      task: await store.resolve(context.var.actor.id, context.req.param("id")),
    }),
  );
  routes.post("/:id/reopen", async (context) =>
    context.json<TaskResponse>({
      task: await store.reopen(context.var.actor.id, context.req.param("id")),
    }),
  );
  routes.post("/:id/again", async (context) => {
    const owner = context.var.actor.id;
    const id = context.req.param("id");
    await runner.again(owner, id);
    return context.json<TaskResponse>({ task: await store.get(owner, id) });
  });
  return routes;
}
