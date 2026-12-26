import { botBrowserComputerPaths } from "@openbot/shared/bot-browser";
import {
  browserNavigateRequestSchema,
  browserRecordingRequestSchema,
  browserTabsRequestSchema,
} from "@openbot/shared/openbot-browser";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { createBotBrowserRecording } from "./bot-browser-recording";
import { createBotBrowserRuntime } from "./bot-browser-runtime";
import {
  BAR_BUDGET_MS,
  BOT_BROWSER_SENTENCES,
  type BotBrowser,
  type BotBrowserRouteDeps,
  botBrowserInstallId,
  botBrowserNetwork,
  botBrowserRequestSeconds,
  CLEAR_BUDGET_MS,
  READ_BUDGET_MS,
  RECORDING_BUDGET_MS,
  viewFor,
} from "./bot-browser-state";
import {
  isWebAddress,
  jsonOnly,
  narrationOnServerClock,
  parsed,
  smallBody,
  withBudget,
} from "./routes-budget";

export {
  type BotBrowser,
  type BotBrowserRouteDeps,
  botBrowserInstallId,
  botBrowserNetwork,
  botBrowserRequestSeconds,
};

/*
 * A BOT'S BROWSER, WORKED BY A PERSON (shared/bot-browser.ts): the bar above a Bot's screen and Record, for whoever holds
 * the Bot's wheel. Every route here sits under the computer routes' own guard (computer/routes.ts), so a person who may
 * not use the Bot has had 404 before reaching any of it, and a person's own browser id never gets this far.
 */

export function createBotBrowser(deps: BotBrowserRouteDeps): BotBrowser {
  const routes = new Hono<{ Variables: AppVariables }>();
  const runtime = createBotBrowserRuntime(deps);
  const recording = createBotBrowserRecording(deps, runtime);

  const readBudget = withBudget(deps.budgetMs?.read ?? READ_BUDGET_MS);
  const recordingBudget = withBudget(
    deps.budgetMs?.recording ?? RECORDING_BUDGET_MS,
  );
  const barBudget = withBudget(deps.budgetMs?.bar ?? BAR_BUDGET_MS);
  const clearBudget = withBudget(deps.budgetMs?.clear ?? CLEAR_BUDGET_MS);

  routes.get("/", readBudget, async (context) => {
    const seat = await runtime.seatFor(
      context.req.param("botId") ?? "",
      context.var.actor,
    );
    const seen = await runtime.look(seat);
    // Said, rather than read as a closed browser: the screen keeps what it last showed, and asks again in a second.
    if (seen.slow) return runtime.tooSlow();
    await runtime.settle(seat, seen);
    return context.json(
      viewFor(
        context.var.actor.id,
        seen.control,
        seen.state,
        deps.recordRefused,
      ),
    );
  });

  routes.post("/tabs", barBudget, jsonOnly, smallBody, async (context) => {
    const body = await parsed(context.req.raw, browserTabsRequestSchema);
    if (!body)
      return context.json({ error: "That tab could not be found." }, 400);
    if (body.action === "new" && body.url && !isWebAddress(body.url))
      return context.json({ error: BOT_BROWSER_SENTENCES.notWeb }, 400);
    return runtime.drive(
      await runtime.seatFor(
        context.req.param("botId") ?? "",
        context.var.actor,
      ),
      context.var.actor.id,
      botBrowserComputerPaths.tabs,
      body,
    );
  });

  routes.post("/navigate", barBudget, jsonOnly, smallBody, async (context) => {
    const body = await parsed(context.req.raw, browserNavigateRequestSchema);
    if (!body) return context.json({ error: "Type an address." }, 400);
    if ("url" in body && !isWebAddress(body.url))
      return context.json({ error: BOT_BROWSER_SENTENCES.notWeb }, 400);
    return runtime.drive(
      await runtime.seatFor(
        context.req.param("botId") ?? "",
        context.var.actor,
      ),
      context.var.actor.id,
      botBrowserComputerPaths.navigate,
      body,
    );
  });

  routes.post(
    "/recording",
    recordingBudget,
    jsonOnly,
    smallBody,
    async (context) => {
      const body = await parsed(context.req.raw, browserRecordingRequestSchema);
      if (!body)
        return context.json({ error: "Name what you are about to do." }, 400);
      const seat = await runtime.seatFor(
        context.req.param("botId") ?? "",
        context.var.actor,
      );
      if (body.action === "stop")
        return recording.stop(seat, context.var.actor.id);
      return recording.start(
        seat,
        {
          actor: context.var.actor,
          origin: context.req.header("origin"),
          cookie: context.req.header("cookie"),
        },
        body,
      );
    },
  );

  // Answered with nothing more than that it was taken, as for the person's own browser: its arrival was noted ahead of
  // the computer routes' guard (computer/routes.ts), so the time is the request's, not the end of signing the person in.
  routes.post("/narration", barBudget, jsonOnly, smallBody, async (context) => {
    const read = await narrationOnServerClock(context.req.raw);
    if (!read.ok) return context.json({ error: read.error }, 400);
    const seat = await runtime.seatFor(
      context.req.param("botId") ?? "",
      context.var.actor,
    );
    const userId = context.var.actor.id;
    let base: string;
    try {
      base = await runtime.where(seat);
    } catch (error) {
      return runtime.failed(error);
    }
    const { state, slow } = await runtime.report(base, seat);
    if (!state && slow) return runtime.tooSlow();
    if (state?.recordingBy !== userId)
      return context.json(
        {
          error: state?.recordingBy
            ? BOT_BROWSER_SENTENCES.someoneElses
            : BOT_BROWSER_SENTENCES.nothingRecording,
        },
        409,
      );
    let taken: { status: number; body: unknown };
    try {
      taken = await runtime.ask(base, seat, botBrowserComputerPaths.narration, {
        body: read.narration,
      });
    } catch (error) {
      return runtime.failed(error);
    }
    if (taken.status < 200 || taken.status >= 300)
      return runtime.refused(taken);
    return context.json({ ok: true });
  });

  routes.post("/clear", clearBudget, async (context) =>
    recording.clear(
      await runtime.seatFor(
        context.req.param("botId") ?? "",
        context.var.actor,
      ),
      context.var.actor,
    ),
  );

  return {
    routes,
    wheelReturned: runtime.wheelReturned,
    wheelMayHaveReturned: runtime.wheelMayHaveReturned,
  };
}
