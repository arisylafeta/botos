import {
  type BotBrowserState,
  botBrowserComputerPaths,
} from "@openbot/shared/bot-browser";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import type { RecorderConnection } from "@openbot/shared/recorder-api";
import type { ComputerSeat } from "../computer/computer-key";
import { reasonWithoutStatement } from "../db/query-failure";
import type { BotBrowserRevokeReason } from "../recorder/connections";
import {
  answered,
  BOT_BROWSER_SENTENCES,
  type BotBrowserRouteDeps,
  CONTROL_PATH,
  heldBy,
  heldConnections,
  ranOut,
  type Seen,
  START_GRACE_MS,
  viewFor,
} from "./bot-browser-state";
import { inBudget, STATE_TIMEOUT_MS } from "./routes-budget";
import { callFailed, computerCaller, computerRefusal } from "./routes-caller";
import { browserState } from "./routes-state";

/**
 * Shared computer-calling, wheel-checking, and connection-settling helpers for a Bot's browser.
 */
export function createBotBrowserRuntime(deps: BotBrowserRouteDeps) {
  const call = computerCaller(deps, {
    slow: BOT_BROWSER_SENTENCES.slow,
    unreachable: BOT_BROWSER_SENTENCES.unreachable,
  });

  /** One call to the computer this seat is on, under the token that computer takes (the gateway's `tokenFor`). */
  const ask = (
    base: string,
    seat: ComputerSeat,
    path: string,
    options: Omit<NonNullable<Parameters<typeof call>[3]>, "token"> = {},
  ) => {
    const token = deps.gateway.tokenFor(seat);
    return call(base, deps.gateway.addressOf(seat), path, {
      ...options,
      ...(token ? { token } : {}),
    });
  };

  const connections = deps.recorder.connections;
  const notSetUp = deps.singleUser
    ? BOT_BROWSER_SENTENCES.notSetUpSingleUser
    : BOT_BROWSER_SENTENCES.notSetUp;
  const refused = (answer: { status: number; body: unknown }) =>
    computerRefusal(answer, {
      notSetUp,
      unreachable: BOT_BROWSER_SENTENCES.unreachable,
    });
  const failed = (error: unknown) =>
    callFailed(error, BOT_BROWSER_SENTENCES.unreachable);
  const conflict = (error: string) => Response.json({ error }, { status: 409 });
  const tooSlow = () =>
    Response.json({ error: BOT_BROWSER_SENTENCES.slow }, { status: 504 });

  /** Whether the Bot's computer is up, and where it is: each within what is left of the request's budget. */
  const statusOf = (seat: ComputerSeat) =>
    inBudget(deps.gateway.status(seat), "status", BOT_BROWSER_SENTENCES.slow);
  const where = (seat: ComputerSeat) =>
    inBudget(deps.gateway.locate(seat), "locate", BOT_BROWSER_SENTENCES.slow);

  /** The Bot's seat for the person asking: their own computer's, or the Bot's own computer when it is isolated. */
  const seatFor = (botId: string, actor: { id: string }) =>
    deps.gateway.seatFor(botId, actor.id);

  /** The Bot's browser state as the computer reported it, checked for the two fields every answer has. */
  const stateOf = (value: unknown) =>
    browserState(value) as BotBrowserState | null;

  /**
   * Who holds the wheel and what the Bot's browser is doing, from the computer at `base`, each within
   * STATE_TIMEOUT_MS and the request's budget.
   */
  async function report(
    base: string,
    seat: ComputerSeat,
  ): Promise<Pick<Seen, "control" | "state" | "slow">> {
    let slow = false;
    const unanswered = (error: unknown) => {
      if (ranOut(error)) slow = true;
      return null;
    };
    const [control, state] = await Promise.all([
      ask(base, seat, CONTROL_PATH, {
        timeoutMs: STATE_TIMEOUT_MS,
      }).then(
        (answer) =>
          answer.status === 200 ? (answer.body as ComputerControlState) : null,
        unanswered,
      ),
      ask(base, seat, botBrowserComputerPaths.state, {
        timeoutMs: STATE_TIMEOUT_MS,
      }).then(
        (answer) => (answer.status === 200 ? stateOf(answer.body) : null),
        unanswered,
      ),
    ]);
    return { control, state, ...(slow ? { slow } : {}) };
  }

  /** What the Bot's computer says now, when it is up. Asking never starts it. */
  async function look(seat: ComputerSeat): Promise<Seen> {
    const unknown = { control: null, state: null, running: false };
    try {
      const { state } = await statusOf(seat);
      if (state === "absent") return { ...unknown, known: true };
      if (state !== "ready") return { ...unknown, known: false };
      return answered(await report(await where(seat), seat));
    } catch (error) {
      return {
        ...unknown,
        known: false,
        ...(ranOut(error) ? { slow: true } : {}),
      };
    }
  }

  /** Pushes the Bot its policy as the connections now say. Logged, never thrown. */
  async function pushPolicy(seat: ComputerSeat, why: string) {
    const botId = seat.botId;
    if (!deps.pushPolicy) return;
    try {
      await inBudget(
        deps.pushPolicy(seat),
        "egress-policy",
        BOT_BROWSER_SENTENCES.slow,
      );
    } catch (error) {
      console.warn(
        JSON.stringify({
          type: "bot-browser-policy-push-failed",
          botId,
          why,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  /** Ends one of this Bot's browser's connections. Never throws. */
  async function revoke(
    connection: RecorderConnection & { userId: string },
    reason: BotBrowserRevokeReason,
  ) {
    try {
      await connections.revoke(connection.userId, connection.id, reason);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-browser-revoke-failed",
          reason,
          error: reasonWithoutStatement(error),
        }),
      );
    }
  }

  /**
   * Revokes the connections this Bot's browser holds that no recording can be using. Never throws.
   */
  async function settle(seat: ComputerSeat, seen: Seen, keep?: string) {
    const botId = seat.botId;
    if (!seen.known) return;
    try {
      const holder = heldBy(seen.control);
      const now = Date.now();
      const leftBehind = (await heldConnections(connections, seat)).filter(
        (connection) =>
          connection.id !== keep &&
          connection.userId !== seen.state?.recordingBy &&
          ((seen.control !== null && connection.userId !== holder) ||
            now - Date.parse(connection.createdAt) > START_GRACE_MS),
      );
      if (leftBehind.length === 0) return;
      for (const connection of leftBehind) await revoke(connection, "ended");
      if (seen.running) await pushPolicy(seat, "left-behind");
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-browser-settle-failed",
          botId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  /**
   * The Bot's computer and what it says, for a caller who must hold the wheel: or what they are told instead.
   */
  async function withTheWheel(
    seat: ComputerSeat,
    userId: string,
  ): Promise<
    | ({ ok: true; base: string } & Pick<Seen, "control" | "state">)
    | { ok: false; response: Response }
  > {
    let base: string;
    try {
      if ((await statusOf(seat)).state !== "ready")
        return {
          ok: false,
          response: conflict(BOT_BROWSER_SENTENCES.takeControl),
        };
      base = await where(seat);
    } catch (error) {
      return { ok: false, response: failed(error) };
    }
    const seen = await report(base, seat);
    // Not said to be another's wheel when the computer only did not answer in time.
    if (seen.slow && heldBy(seen.control) !== userId)
      return { ok: false, response: tooSlow() };
    if (heldBy(seen.control) !== userId)
      return {
        ok: false,
        response: conflict(BOT_BROWSER_SENTENCES.takeControl),
      };
    return { ok: true, base, ...seen };
  }

  /** One request the bar makes, for the person at the wheel: answered with the Bot's browser after it. */
  async function drive(
    seat: ComputerSeat,
    userId: string,
    path: string,
    body: unknown,
  ): Promise<Response> {
    const wheel = await withTheWheel(seat, userId);
    if (!wheel.ok) return wheel.response;
    let taken: { status: number; body: unknown };
    try {
      taken = await ask(wheel.base, seat, path, { body });
    } catch (error) {
      return failed(error);
    }
    if (taken.status < 200 || taken.status >= 300) return refused(taken);
    return Response.json(
      viewFor(
        userId,
        wheel.control,
        stateOf(taken.body) ?? wheel.state,
        deps.recordRefused,
      ),
    );
  }

  async function wheelReturned(seat: ComputerSeat) {
    try {
      const held = await heldConnections(connections, seat);
      if (held.length === 0) return;
      for (const connection of held) await revoke(connection, "ended");
      await pushPolicy(seat, "wheel-returned");
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-browser-settle-failed",
          botId: seat.botId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  async function wheelMayHaveReturned(seat: ComputerSeat) {
    await settle(seat, await look(seat));
  }

  return {
    ask,
    connections,
    notSetUp,
    refused,
    failed,
    conflict,
    tooSlow,
    statusOf,
    where,
    seatFor,
    stateOf,
    report,
    look,
    pushPolicy,
    revoke,
    settle,
    withTheWheel,
    drive,
    wheelReturned,
    wheelMayHaveReturned,
  };
}

export type BotBrowserRuntime = ReturnType<typeof createBotBrowserRuntime>;
