import {
  type BrowserOpenRequest,
  type BrowserState,
  browserComputerPaths,
  browserOpenRequestSchema,
} from "@openbot/shared/openbot-browser";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import type { AppVariables, AuthenticatedActor } from "../auth/guards";
import { reasonWithoutStatement } from "../db/query-failure";
import { type recorderAudit, recorderConnected } from "../recorder/connected";
import { personBrowserId, personBrowserInstallId } from "./person";
import {
  BROWSER_NO_ADDRESS,
  BROWSER_SENTENCES,
  type BrowserRouteDeps,
  inBudget,
  OPEN_TIMEOUT_MS,
  OPENBOT_BROWSER_LABEL,
} from "./routes-budget";
import { type BrowserAsk, holdsBrowserConnection } from "./routes-caller";
import {
  type BrowserStateHelpers,
  browserState,
  keeps,
  reachesAt,
} from "./routes-state";

/** Who is asking, and what of their request opening their browser needs. */
export type Asker = {
  actor: AuthenticatedActor;
  origin: string | undefined;
  cookie: string | undefined;
};

export function askerOf(context: {
  var: AppVariables;
  req: { header(name: string): string | undefined };
}): Asker {
  return {
    actor: context.var.actor,
    origin: context.req.header("origin"),
    cookie: context.req.header("cookie"),
  };
}

type ConnectResult =
  | { ok: true; state: BrowserState | null }
  | { ok: false; response: Response };

/**
 * Serialized browser open and Recorder connection mint/exchange helpers for a person's browser.
 */
export function createBrowserConnector(input: {
  deps: BrowserRouteDeps;
  ask: BrowserAsk;
  audit: ReturnType<typeof recorderAudit>;
  state: BrowserStateHelpers;
  refused: (answer: { status: number; body: unknown }) => Response;
  unreachable: (error: unknown) => Response;
  notSetUp: string;
}) {
  const { deps, ask, audit, state, refused, unreachable, notSetUp } = input;
  /** Each person's open in progress, which the next one waits for. */
  const connecting = new Map<string, Promise<void>>();

  /**
   * Opens the person's browser, or brings it forward, with its Recorder connected as them.
   * Serialized per person so concurrent opens never revoke each other's newly minted connection.
   */
  async function connect(asker: Asker): Promise<ConnectResult> {
    const key = asker.actor.id;
    const run = (connecting.get(key) ?? Promise.resolve()).then(() =>
      connectNow(asker),
    );
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    connecting.set(key, settled);
    void settled.then(() => {
      if (connecting.get(key) === settled) connecting.delete(key);
    });
    return run;
  }

  /** One open of the person's browser on its computer, with or without a new Recorder connection. */
  async function openOn(
    base: string,
    computerId: string,
    request: BrowserOpenRequest,
  ): Promise<ConnectResult> {
    try {
      const answer = await ask(base, computerId, browserComputerPaths.open, {
        body: request,
        timeoutMs: OPEN_TIMEOUT_MS,
      });
      if (answer.status < 200 || answer.status >= 300)
        return { ok: false, response: refused(answer) };
      const reported = browserState(answer.body);
      if (reported?.browser && reported.window)
        return { ok: true, state: reported };
      // The computer answers its state; one that answered something else is asked for it.
      const asked = await state.askState(base, computerId);
      return {
        ok: true,
        state: typeof asked === "object" ? asked.state : null,
      };
    } catch (error) {
      return { ok: false, response: unreachable(error) };
    }
  }

  /** One open, `connect`'s turn: keeps a standing connection, or mints and exchanges a new one. */
  async function connectNow(asker: Asker): Promise<ConnectResult> {
    const refuse = (error: string, status: number) => ({
      ok: false as const,
      response: Response.json({ error }, { status }),
    });
    const { actor } = asker;
    const computerId = personBrowserId(actor.id);
    const computers = deps.computers;
    if (!computers) return refuse(state.unavailable, 503);
    const openbotUrl = deps.openbotUrl(asker.origin);
    if (!openbotUrl) {
      console.warn(
        JSON.stringify({
          type: "browser-open-no-address",
          error: BROWSER_NO_ADDRESS,
        }),
      );
      return refuse(notSetUp, 503);
    }
    let base: string;
    try {
      base = await inBudget(computers.locate(computerId), "locate");
    } catch (error) {
      return { ok: false, response: unreachable(error) };
    }

    const installId = personBrowserInstallId(computerId);
    const held = (await deps.recorder.connections.list(actor.id)).find(
      (connection) => connection.installId === installId,
    );
    if (held) {
      const kept = await openOn(base, computerId, {});
      if (!kept.ok) return kept;
      if (kept.state && keeps(kept.state, held.id, actor.id, openbotUrl))
        return kept;
    }

    const minted = await deps.recorder.connections.mintCode(
      actor.id,
      "openbot-browser",
      await deps.recorder.sealOrganizationSession(asker.cookie),
    );
    if (!minted) {
      await audit({
        eventType: "recorder.connect_refused",
        targetType: "recorder_connection",
        actorUserId: actor.id,
        payload: { reason: "too_many_codes", via: "openbot-browser" },
      });
      return refuse(BROWSER_SENTENCES.tooMany, 429);
    }
    let made: Awaited<
      ReturnType<BrowserRouteDeps["recorder"]["connections"]["exchange"]>
    >;
    try {
      made = await deps.recorder.connections.exchange({
        code: minted.code,
        label: OPENBOT_BROWSER_LABEL,
        extensionId: RECORDER_EXTENSION_ID,
        installId: personBrowserInstallId(computerId),
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "browser-connect-failed",
          error: reasonWithoutStatement(error),
        }),
      );
      return refuse(BROWSER_SENTENCES.notConnected, 500);
    }
    if (!made) return refuse(BROWSER_SENTENCES.notConnected, 500);
    recorderConnected({
      userId: made.userId,
      onConnected: deps.recorder.onConnected,
    });
    const user = await deps.recorder.user(actor.id);
    if (!user) return refuse(BROWSER_SENTENCES.noPerson, 500);

    const request = browserOpenRequestSchema.safeParse({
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
    } satisfies BrowserOpenRequest);
    if (!request.success) return refuse(BROWSER_SENTENCES.notConnected, 500);
    return openOn(base, computerId, request.data);
  }

  /**
   * Before Record: when the Recorder in the person's open browser has lost its connection, reconnects it as Open does.
   */
  async function connectedForRecording(asker: Asker): Promise<Response | null> {
    const computers = deps.computers;
    if (!computers) return null;
    const computerId = personBrowserId(asker.actor.id);
    let base: string;
    try {
      base = await inBudget(computers.locate(computerId), "locate");
    } catch (error) {
      return unreachable(error);
    }
    const asked = await state.askState(base, computerId);
    if (asked === "silent")
      return Response.json({ error: state.notAnswering }, { status: 504 });
    const reported = typeof asked === "object" ? asked.state : null;
    if (!reported?.open) return null;
    const standing = await holdsBrowserConnection(
      deps.recorder.connections,
      asker.actor.id,
    );
    const recorder = reported.recorder;
    const openbotUrl = deps.openbotUrl(asker.origin);
    const holdsIt =
      recorder === undefined ||
      (recorder.connected &&
        recorder.userId === asker.actor.id &&
        (openbotUrl === null || reachesAt(recorder, openbotUrl)));
    if (standing && holdsIt) return null;
    const again = await connect(asker);
    return again.ok ? null : again.response;
  }

  return { connect, connectedForRecording };
}
