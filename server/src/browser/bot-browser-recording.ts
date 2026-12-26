import {
  BOT_BROWSER_VIA,
  type BotBrowserComputerClearRequest,
  type BotBrowserComputerRecordingRequest,
  botBrowserComputerPaths,
  botBrowserComputerRecordingRequestSchema,
} from "@openbot/shared/bot-browser";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import type { AuthenticatedActor } from "../auth/guards";
import type { ComputerSeat } from "../computer/computer-key";
import { actorOf } from "../computer/route-context";
import { reasonWithoutStatement } from "../db/query-failure";
import { recorderAudit, recorderConnected } from "../recorder/connected";
import type { RecorderConnectionStore } from "../recorder/connections";
import type { BotBrowserRuntime } from "./bot-browser-runtime";
import {
  answered,
  BOT_BROWSER_NO_ADDRESS,
  BOT_BROWSER_SENTENCES,
  type BotBrowserRouteDeps,
  botBrowserInstallId,
  CLEAR_TIMEOUT_MS,
  CLOSED_BOT_BROWSER,
  heldConnections,
  labelFor,
  START_TIMEOUT_MS,
  STOP_TIMEOUT_MS,
  viewFor,
} from "./bot-browser-state";

/**
 * Recording start/stop and browser clearing workflows for a Bot's browser.
 */
export function createBotBrowserRecording(
  deps: BotBrowserRouteDeps,
  runtime: BotBrowserRuntime,
) {
  const audit = recorderAudit(deps.auditStore);
  const {
    ask,
    connections,
    notSetUp,
    refused,
    failed,
    conflict,
    tooSlow,
    statusOf,
    where,
    stateOf,
    report,
    pushPolicy,
    revoke,
    settle,
    withTheWheel,
  } = runtime;

  /** Each Bot's start in progress, which the next one waits for. */
  const starting = new Map<string, Promise<void>>();

  function start(
    seat: ComputerSeat,
    asker: { actor: AuthenticatedActor; origin?: string; cookie?: string },
    request: { title: string; language?: string },
  ): Promise<Response> {
    const botId = seat.botId;
    const run = (starting.get(botId) ?? Promise.resolve()).then(() =>
      startNow(seat, asker, request),
    );
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    starting.set(botId, settled);
    void settled.then(() => {
      if (starting.get(botId) === settled) starting.delete(botId);
    });
    return run;
  }

  /**
   * Record: for the person at the wheel, while nothing records. Mints and exchanges a Recorder connection under the
   * Bot's browser's install id, widens the Bot's egress policy, and starts recording on the computer.
   */
  async function startNow(
    seat: ComputerSeat,
    asker: { actor: AuthenticatedActor; origin?: string; cookie?: string },
    request: { title: string; language?: string },
  ): Promise<Response> {
    const botId = seat.botId;
    const { actor } = asker;
    // Before the wheel or the computer is asked, and long before a connection is minted for a profile others can read.
    if (deps.recordRefused)
      return Response.json({ error: deps.recordRefused }, { status: 403 });
    const wheel = await withTheWheel(seat, actor.id);
    if (!wheel.ok) return wheel.response;
    if (!wheel.state)
      return Response.json(
        { error: BOT_BROWSER_SENTENCES.unreachable },
        { status: 502 },
      );
    if (wheel.state.recordingBy)
      return conflict(
        wheel.state.recordingBy === actor.id
          ? BOT_BROWSER_SENTENCES.alreadyRecording
          : BOT_BROWSER_SENTENCES.someoneElses,
      );
    const openbotUrl = deps.openbotUrl(asker.origin);
    if (!openbotUrl) {
      console.warn(
        JSON.stringify({
          type: "bot-browser-record-no-address",
          error: BOT_BROWSER_NO_ADDRESS,
        }),
      );
      return Response.json({ error: notSetUp }, { status: 503 });
    }

    const minted = await connections.mintCode(
      actor.id,
      BOT_BROWSER_VIA,
      await deps.recorder.sealOrganizationSession(asker.cookie),
    );
    if (!minted) {
      await audit({
        eventType: "recorder.connect_refused",
        targetType: "recorder_connection",
        actorUserId: actor.id,
        payload: { reason: "too_many_codes", via: BOT_BROWSER_VIA },
      });
      return Response.json(
        { error: BOT_BROWSER_SENTENCES.tooMany },
        { status: 429 },
      );
    }
    const label = labelFor(
      (await deps.botName?.(actor, botId).catch(() => null)) ?? null,
    );
    let made: Awaited<ReturnType<RecorderConnectionStore["exchange"]>>;
    try {
      made = await connections.exchange({
        code: minted.code,
        label,
        extensionId: RECORDER_EXTENSION_ID,
        installId: botBrowserInstallId(botId),
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-browser-connect-failed",
          botId,
          error: reasonWithoutStatement(error),
        }),
      );
      return Response.json(
        { error: BOT_BROWSER_SENTENCES.notConnected },
        { status: 500 },
      );
    }
    if (!made)
      return Response.json(
        { error: BOT_BROWSER_SENTENCES.notConnected },
        { status: 500 },
      );
    recorderConnected({
      userId: made.userId,
      onConnected: deps.recorder.onConnected,
    });
    const mine = { ...made.connection, userId: actor.id };
    /** The start did not happen: its connection goes, and with it the Bot's wider policy. */
    const unmade = async (response: Response) => {
      await revoke(mine, "not-started");
      await pushPolicy(seat, "not-started");
      return response;
    };
    const user = await deps.recorder.user(actor.id);
    if (!user)
      return unmade(
        Response.json(
          { error: BOT_BROWSER_SENTENCES.noPerson },
          { status: 500 },
        ),
      );
    const body = botBrowserComputerRecordingRequestSchema.safeParse({
      action: "start",
      title: request.title,
      ...(request.language ? { language: request.language } : {}),
      by: actor.id,
      connection: {
        openbotUrl,
        token: made.token,
        connectionId: made.connection.id,
        user: {
          id: user.id,
          name: user.name.slice(0, 200),
          email: user.email.slice(0, 320),
        },
      },
    } satisfies BotBrowserComputerRecordingRequest);
    if (!body.success)
      return unmade(
        Response.json(
          { error: BOT_BROWSER_SENTENCES.notConnected },
          { status: 500 },
        ),
      );

    await settle(seat, answered(wheel), made.connection.id);
    await pushPolicy(seat, "recording");
    let answer: { status: number; body: unknown };
    try {
      answer = await ask(wheel.base, seat, botBrowserComputerPaths.recording, {
        body: body.data,
        timeoutMs: START_TIMEOUT_MS,
      });
    } catch (error) {
      return unmade(failed(error));
    }
    if (answer.status < 200 || answer.status >= 300)
      return unmade(refused(answer));
    return Response.json(
      viewFor(
        actor.id,
        wheel.control,
        stateOf(answer.body) ?? wheel.state,
        deps.recordRefused,
      ),
    );
  }

  /**
   * Stop: only the recording person's, and only while it runs. Revokes their connection and restores the Bot's policy.
   */
  async function stop(seat: ComputerSeat, userId: string): Promise<Response> {
    let base: string;
    try {
      const { state } = await statusOf(seat);
      if (state === "absent") {
        await settle(seat, {
          control: null,
          state: null,
          running: false,
          known: true,
        });
        return conflict(BOT_BROWSER_SENTENCES.nothingRecording);
      }
      if (state !== "ready")
        return Response.json(
          { error: BOT_BROWSER_SENTENCES.unreachable },
          { status: 502 },
        );
      base = await where(seat);
    } catch (error) {
      return failed(error);
    }
    const seen = answered(await report(base, seat));
    if (!seen.state)
      return seen.slow
        ? tooSlow()
        : Response.json(
            { error: BOT_BROWSER_SENTENCES.unreachable },
            { status: 502 },
          );
    const recordingBy = seen.state.recordingBy;
    if (recordingBy !== userId) {
      await settle(seat, seen);
      return conflict(
        recordingBy
          ? BOT_BROWSER_SENTENCES.someoneElses
          : BOT_BROWSER_SENTENCES.nothingRecording,
      );
    }
    let answer: { status: number; body: unknown };
    try {
      answer = await ask(base, seat, botBrowserComputerPaths.recording, {
        body: { action: "stop" } satisfies BotBrowserComputerRecordingRequest,
        timeoutMs: STOP_TIMEOUT_MS,
      });
    } catch (error) {
      return failed(error);
    }
    const ended = answer.status >= 200 && answer.status < 300;
    if (ended || answer.status === 409) {
      for (const connection of await heldConnections(connections, seat))
        if (connection.userId === userId) await revoke(connection, "stopped");
      await pushPolicy(seat, "stopped");
    }
    if (!ended) return refused(answer);
    return Response.json(
      viewFor(
        userId,
        seen.control,
        stateOf(answer.body) ?? seen.state,
        deps.recordRefused,
      ),
    );
  }

  /**
   * Clear the Bot's browser: wipes its profile while the person holds the wheel, records `browserCleared`, and revokes
   * any connection left behind.
   */
  async function clear(
    seat: ComputerSeat,
    actor: AuthenticatedActor,
  ): Promise<Response> {
    const botId = seat.botId;
    const wheel = await withTheWheel(seat, actor.id);
    if (!wheel.ok) return wheel.response;
    let answer: { status: number; body: unknown };
    try {
      answer = await ask(wheel.base, seat, botBrowserComputerPaths.clear, {
        body: { by: actor.id } satisfies BotBrowserComputerClearRequest,
        timeoutMs: CLEAR_TIMEOUT_MS,
      });
    } catch (error) {
      return failed(error);
    }
    if (answer.status < 200 || answer.status >= 300) return refused(answer);
    try {
      await deps.gateway.browserCleared(seat, actorOf(actor));
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-browser-cleared-not-recorded",
          botId,
          error: reasonWithoutStatement(error),
        }),
      );
      return Response.json(
        { error: BOT_BROWSER_SENTENCES.clearedNotFinished },
        { status: 500 },
      );
    }
    const held = await heldConnections(connections, seat).catch(() => []);
    for (const connection of held) await revoke(connection, "ended");
    if (held.length > 0) await pushPolicy(seat, "cleared");
    return Response.json(
      viewFor(
        actor.id,
        wheel.control,
        stateOf(answer.body) ?? CLOSED_BOT_BROWSER,
        deps.recordRefused,
      ),
    );
  }

  return { start, stop, clear };
}
