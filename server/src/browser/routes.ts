import {
  type BrowserOpenResponse,
  type BrowserProduct,
  type BrowserState,
  type BrowserWindow,
  browserComputerPaths,
  browserNavigateRequestSchema,
  browserRecordingRequestSchema,
  browserTabsRequestSchema,
} from "@openbot/shared/openbot-browser";
import { Hono } from "hono";
import { recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { reasonWithoutStatement } from "../db/query-failure";
import { recorderAudit } from "../recorder/connected";
import { personBrowserId, personBrowserInstallId } from "./person";
import {
  ACTIVITY_STALE_MS,
  BROWSER_SENTENCES,
  BrowserCallError,
  type BrowserComputers,
  type BrowserRouteDeps,
  browserRequestSeconds,
  CALL_BUDGET_MS,
  CALL_TIMEOUT_MS,
  CLEAR_TIMEOUT_MS,
  DEV_ACTOR_EMAIL,
  inBudget,
  isWebAddress,
  jsonOnly,
  narrationOnServerClock,
  OPEN_BUDGET_MS,
  OPENBOT_BROWSER_LABEL,
  parsed,
  requestSecondsFor,
  STATE_TIMEOUT_MS,
  smallBody,
  stampNarrationArrival,
  withBudget,
} from "./routes-budget";
import {
  browserCaller,
  browserConnectionRevoked,
  callFailed,
  computerCaller,
  computerRefusal,
} from "./routes-caller";
import { askerOf, createBrowserConnector } from "./routes-connect";
import { createRealBrowserOpener, realBrowserOf } from "./routes-real";
import {
  browserState,
  createBrowserStateHelpers,
  narrationOf,
  newestActivity,
} from "./routes-state";

export {
  ACTIVITY_STALE_MS,
  BrowserCallError,
  type BrowserComputers,
  type BrowserRouteDeps,
  browserConnectionRevoked,
  browserRequestSeconds,
  browserState,
  CALL_BUDGET_MS,
  CALL_TIMEOUT_MS,
  callFailed,
  computerCaller,
  computerRefusal,
  inBudget,
  isWebAddress,
  jsonOnly,
  narrationOnServerClock,
  newestActivity,
  OPEN_BUDGET_MS,
  OPENBOT_BROWSER_LABEL,
  realBrowserOf,
  requestSecondsFor,
  STATE_TIMEOUT_MS,
  smallBody,
  stampNarrationArrival,
  withBudget,
};

/**
 * The person's own OpenBot browser: open it, see it, record in it, narrate, move between its tabs and close it. Every
 * route is the signed-in person's own browser, named from who is asking (browser/person.ts), so there is no id in the
 * path to ask for anybody else's.
 */
export function createBrowserRoutes(deps: BrowserRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const audit = recorderAudit(deps.auditStore);
  /** The route's budget, from the request's arrival: every wait in it shares it (`answerBy`). */
  const openBudget = withBudget(deps.budgetMs?.open ?? OPEN_BUDGET_MS);
  const callBudget = withBudget(deps.budgetMs?.call ?? CALL_BUDGET_MS);
  const ask = browserCaller(deps);
  /** What the person is told when OpenBot's own setup stops their browser opening: ask an admin, unless they are it. */
  const notSetUp = deps.singleUser
    ? BROWSER_SENTENCES.notSetUpSingleUser
    : BROWSER_SENTENCES.notSetUp;
  const refused = (answer: { status: number; body: unknown }) =>
    computerRefusal(answer, {
      notSetUp,
      unreachable: BROWSER_SENTENCES.unreachable,
    });
  const unreachable = (error: unknown) =>
    callFailed(error, BROWSER_SENTENCES.unreachable);

  const state = createBrowserStateHelpers(deps, ask);
  const openReal = createRealBrowserOpener(deps, ask, refused, unreachable);
  const connector = createBrowserConnector({
    deps,
    ask,
    audit,
    state,
    refused,
    unreachable,
    notSetUp,
  });

  /** Forwards one request to the person's browser. */
  async function forward(
    userId: string,
    path: string,
    body: unknown,
    answer: (reported: BrowserState | null) => Promise<unknown> = async (
      reported,
    ) => (reported ? state.view(userId, reported) : state.currentState(userId)),
  ): Promise<Response> {
    const computerId = personBrowserId(userId);
    const computers = deps.computers;
    if (!computers)
      return Response.json({ error: state.unavailable }, { status: 503 });
    let taken: { status: number; body: unknown };
    try {
      const base = await inBudget(computers.locate(computerId), "locate");
      taken = await ask(base, computerId, path, { body });
    } catch (error) {
      return unreachable(error);
    }
    if (taken.status < 200 || taken.status >= 300) return refused(taken);
    return Response.json(await answer(browserState(taken.body)));
  }

  routes.get("/", deps.requireUser, async (context) =>
    context.json(await state.apiState(context.var.actor.id)),
  );

  routes.post("/open", openBudget, deps.requireUser, async (context) => {
    // Hosted OpenBot shows the person a cloud browser, and there is no everyday browser of theirs to bring forward.
    if (deps.computers?.shows === "native") {
      const real = await openReal(context.var.actor.id);
      if (real) return real;
    }
    const computerId = personBrowserId(context.var.actor.id);
    const connected = await connector.connect(askerOf(context));
    if (!connected.ok) return connected.response;
    const reported = connected.state;
    const browser: BrowserProduct | undefined = reported?.browser;
    const window: BrowserWindow | undefined = reported?.window;
    const narration = reported ? narrationOf(reported) : undefined;
    if (!browser || !window || !narration)
      return context.json({ error: BROWSER_SENTENCES.unclear }, 502);
    const answer: BrowserOpenResponse = {
      ok: true,
      computerId,
      browser,
      window,
      narration,
    };
    return context.json(answer);
  });

  routes.post(
    "/recording",
    openBudget,
    deps.requireUser,
    jsonOnly,
    smallBody,
    async (context) => {
      const body = await parsed(context.req.raw, browserRecordingRequestSchema);
      if (!body)
        return context.json({ error: "Name what you are about to do." }, 400);
      if (body.action === "start") {
        const instead = await connector.connectedForRecording(askerOf(context));
        if (instead) return instead;
      }
      return forward(
        context.var.actor.id,
        browserComputerPaths.recording,
        body,
      );
    },
  );

  // Answered with nothing more than that it was taken: a phrase comes every few seconds while the person talks, and
  // the page polls the state on its own.
  routes.post(
    "/narration",
    callBudget,
    stampNarrationArrival,
    deps.requireUser,
    jsonOnly,
    smallBody,
    async (context) => {
      const read = await narrationOnServerClock(context.req.raw);
      if (!read.ok) return context.json({ error: read.error }, 400);
      return forward(
        context.var.actor.id,
        browserComputerPaths.narration,
        read.narration,
        async () => ({ ok: true }),
      );
    },
  );

  routes.post(
    "/tabs",
    callBudget,
    deps.requireUser,
    jsonOnly,
    smallBody,
    async (context) => {
      const body = await parsed(context.req.raw, browserTabsRequestSchema);
      if (!body)
        return context.json({ error: "That tab could not be found." }, 400);
      if (body.action === "new" && body.url && !isWebAddress(body.url))
        return context.json({ error: BROWSER_SENTENCES.notWeb }, 400);
      return forward(context.var.actor.id, browserComputerPaths.tabs, body);
    },
  );

  routes.post(
    "/navigate",
    callBudget,
    deps.requireUser,
    jsonOnly,
    smallBody,
    async (context) => {
      const body = await parsed(context.req.raw, browserNavigateRequestSchema);
      if (!body) return context.json({ error: "Type an address." }, 400);
      if ("url" in body && !isWebAddress(body.url))
        return context.json({ error: BROWSER_SENTENCES.notWeb }, 400);
      return forward(context.var.actor.id, browserComputerPaths.navigate, body);
    },
  );

  routes.post("/close", callBudget, deps.requireUser, async (context) =>
    forward(context.var.actor.id, browserComputerPaths.close, {}),
  );

  /**
   * Clear the person's browser: wipes it, audits, revokes its Recorder connection, and reopens it if it was open.
   */
  routes.post("/clear", openBudget, deps.requireUser, async (context) => {
    const actor = context.var.actor;
    const computerId = personBrowserId(actor.id);
    const computers = deps.computers;
    if (!computers) return context.json({ error: state.unavailable }, 503);
    let base: string;
    let answer: { status: number; body: unknown };
    let wasOpen: boolean;
    try {
      base = await inBudget(computers.locate(computerId), "locate");
      const before = await state.askState(base, computerId);
      // A browser that is not answering was open, and is opened again: being stuck is the reason to clear one.
      wasOpen =
        before === "silent" ||
        (typeof before === "object" && before.state.open);
      answer = await ask(base, computerId, browserComputerPaths.clear, {
        method: "POST",
        timeoutMs: CLEAR_TIMEOUT_MS,
      });
    } catch (error) {
      return unreachable(error);
    }
    if (answer.status < 200 || answer.status >= 300) return refused(answer);
    if (deps.auditStore) {
      try {
        await recordAuditEvent(deps.auditStore, {
          eventType: "computer.browser_cleared",
          targetType: "computer",
          targetId: computerId,
          ...(actor.email === DEV_ACTOR_EMAIL ? {} : { actorUserId: actor.id }),
          payload: {
            actor: actor.id,
            reason:
              "the person cleared their own browser: its cookies, saved passwords, history and site storage",
          },
        });
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "browser-cleared-not-recorded",
            error: reasonWithoutStatement(error),
          }),
        );
        return context.json(
          { error: BROWSER_SENTENCES.clearedNotFinished },
          500,
        );
      }
    }
    try {
      const installId = personBrowserInstallId(computerId);
      for (const connection of await deps.recorder.connections.list(actor.id))
        if (connection.installId === installId)
          await deps.recorder.connections.revoke(
            actor.id,
            connection.id,
            "cleared",
          );
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "browser-cleared-connection-not-revoked",
          error: reasonWithoutStatement(error),
        }),
      );
      return context.json({ error: BROWSER_SENTENCES.clearedNotFinished }, 500);
    }
    if (!wasOpen) return context.json(await state.currentState(actor.id));
    const opened = await connector.connect(askerOf(context));
    if (!opened.ok) {
      console.warn(
        JSON.stringify({
          type: "browser-not-reopened-after-clear",
          status: opened.response.status,
        }),
      );
      return context.json(await state.currentState(actor.id));
    }
    return context.json(
      opened.state
        ? await state.view(actor.id, opened.state)
        : await state.currentState(actor.id),
    );
  });

  return routes;
}
