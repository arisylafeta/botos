import { browserComputerPaths } from "@openbot/shared/openbot-browser";
import type { RecorderConnection } from "@openbot/shared/recorder-api";
import { type SeatAddress, seatHeaders } from "../computer/client";
import { checkComputerAddress } from "../computer/target";
import { personBrowserId, personBrowserInstallId } from "./person";
import {
  BROWSER_SENTENCES,
  BrowserCallError,
  type BrowserRouteDeps,
  budgetLeft,
  CALL_TIMEOUT_MS,
  DISCONNECT_TIMEOUT_MS,
} from "./routes-budget";

/** How much of the computer's sentence a failure's log line keeps: every sentence it says, and never a page of text. */
const ERROR_LOG_CHARS = 500;

/** What a person is told when the computer does not answer: about their own browser, unless a caller says whose. */
const NOT_ANSWERED = {
  slow: BROWSER_SENTENCES.slow,
  unreachable: BROWSER_SENTENCES.unreachable,
};

/** One computer route for a person's browser (or a Bot's, browser/bot-browser.ts), under that computer's token
 * (`token`, which the caller names because the computer it goes to decides it) with the browser in `x-openbot-bot-id`:
 * a GET, or a POST of `body` (a POST with no body when `method` says so). */
export function computerCaller(
  deps: Pick<BrowserRouteDeps, "fetchImpl" | "callTimeoutMs">,
  words: { slow: string; unreachable: string } = NOT_ANSWERED,
) {
  const doFetch = deps.fetchImpl ?? fetch;
  const callTimeoutMs = deps.callTimeoutMs ?? CALL_TIMEOUT_MS;
  return async function ask(
    base: string,
    /** The browser's id, or a Bot's seat as the gateway names it (`addressOf`): with its person on the shared computer. */
    computerId: SeatAddress,
    path: string,
    options: {
      /** The token of the computer at `base`. */
      token?: string;
      body?: unknown;
      method?: "POST";
      timeoutMs?: number;
      /** A status that is an answer here rather than a failure, which is therefore not logged as one. */
      answers?: number;
      /** Asked whatever is left of the request's budget: the state read after the work, which is bounded itself. */
      pastBudget?: boolean;
    } = {},
  ): Promise<{ status: number; body: unknown }> {
    const { body } = options;
    // The request's budget cuts a call short; spent already, the call is not made.
    const timeoutMs = Math.min(
      options.timeoutMs ?? callTimeoutMs,
      options.pastBudget ? Number.POSITIVE_INFINITY : budgetLeft(),
    );
    if (timeoutMs <= 0) {
      console.warn(
        JSON.stringify({ type: "browser-computer-slow", path, budget: true }),
      );
      throw new BrowserCallError(words.slow, 504);
    }
    const checked = checkComputerAddress(base);
    if (!checked.allowed) throw new BrowserCallError(checked.reason);
    let response: Response;
    try {
      response = await doFetch(`${base.replace(/\/$/, "")}${path}`, {
        method: options.method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          ...seatHeaders(computerId),
          ...(options.token
            ? { "x-openbot-computer-token": options.token }
            : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        console.warn(
          JSON.stringify({ type: "browser-computer-slow", path, timeoutMs }),
        );
        throw new BrowserCallError(words.slow, 504);
      }
      console.error(
        JSON.stringify({
          type: "browser-computer-unreachable",
          path,
          error: error instanceof Error ? error.name : String(error),
        }),
      );
      throw new BrowserCallError(words.unreachable);
    }
    const answered: unknown = await response.json().catch(() => null);
    if (response.status >= 500 && response.status !== options.answers) {
      const said = (answered as { error?: unknown } | null)?.error;
      console.warn(
        JSON.stringify({
          type: "browser-computer-failed",
          path,
          status: response.status,
          ...(typeof said === "string" && said
            ? { error: said.slice(0, ERROR_LOG_CHARS) }
            : {}),
        }),
      );
    }
    return { status: response.status, body: answered };
  };
}

/** `computerCaller` for a person's own browser, under the token its computer takes. */
export function browserCaller(
  deps: Pick<BrowserRouteDeps, "computers" | "fetchImpl" | "callTimeoutMs">,
) {
  const ask = computerCaller(deps);
  return (
    base: string,
    computerId: string,
    path: string,
    options: Omit<NonNullable<Parameters<typeof ask>[3]>, "token"> = {},
  ) => {
    const token = deps.computers?.tokenFor(computerId);
    return ask(base, computerId, path, {
      ...options,
      ...(token ? { token } : {}),
    });
  };
}

export type BrowserAsk = ReturnType<typeof browserCaller>;

/** Whether these, a person's live connections, hold one for their OpenBot browser. */
export function holdsBrowserConnectionIn(
  live: readonly RecorderConnection[],
  userId: string,
): boolean {
  const installId = personBrowserInstallId(personBrowserId(userId));
  return live.some((connection) => connection.installId === installId);
}

/** Whether OpenBot holds a live Recorder connection for this person's OpenBot browser. */
export async function holdsBrowserConnection(
  connections: BrowserRouteDeps["recorder"]["connections"],
  userId: string,
): Promise<boolean> {
  return holdsBrowserConnectionIn(await connections.list(userId), userId);
}

/**
 * Tells a person's own OpenBot browser that OpenBot revoked its Recorder connection: what a Disconnect in Settings,
 * Browsers does next (recorder/routes.ts, wired in app.ts).
 */
export function browserConnectionRevoked(
  deps: Pick<
    BrowserRouteDeps,
    "computers" | "recorder" | "fetchImpl" | "callTimeoutMs"
  >,
): (userId: string, connection: RecorderConnection) => Promise<void> {
  const ask = browserCaller(deps);
  return async (userId, connection) => {
    const computers = deps.computers;
    const computerId = personBrowserId(userId);
    if (
      !computers ||
      connection.via !== "openbot-browser" ||
      connection.installId !== personBrowserInstallId(computerId)
    )
      return;
    try {
      if (await holdsBrowserConnection(deps.recorder.connections, userId))
        return;
      if (!(await computers.running(computerId))) return;
      const base = await computers.locate(computerId);
      const answer = await ask(
        base,
        computerId,
        browserComputerPaths.disconnect,
        {
          method: "POST",
          timeoutMs: deps.callTimeoutMs ?? DISCONNECT_TIMEOUT_MS,
        },
      );
      // A browser that is not open has nothing to forget (409): it is handed a new connection when it opens.
      if (
        (answer.status >= 200 && answer.status < 300) ||
        answer.status === 409
      )
        return;
      console.warn(
        JSON.stringify({
          type: "browser-disconnect-refused",
          status: answer.status,
        }),
      );
    } catch (error) {
      // An unreachable or slow computer is logged where it was asked.
      if (!(error instanceof BrowserCallError))
        console.error(
          JSON.stringify({
            type: "browser-disconnect-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
  };
}

/**
 * The computer's refusal, for the person: keeps 400/409 sentences, maps 503 to `words.notSetUp`,
 * and normalizes internal/5xx refusals onto 502.
 */
export function computerRefusal(
  answer: { status: number; body: unknown },
  words: { notSetUp: string; unreachable: string },
): Response {
  const said = (answer.body as { error?: unknown } | null)?.error;
  const sentence = typeof said === "string" && said ? said : null;
  if (answer.status === 503)
    return Response.json({ error: words.notSetUp }, { status: 503 });
  if (answer.status === 400 || answer.status === 409)
    return Response.json(
      { error: sentence ?? words.unreachable },
      { status: answer.status },
    );
  return Response.json(
    {
      error: answer.status >= 500 && sentence ? sentence : words.unreachable,
    },
    { status: 502 },
  );
}

/** A call to the computer that got no answer, for the person: what `computerCaller` said, else `unreachable`. */
export function callFailed(error: unknown, unreachable: string): Response {
  return error instanceof BrowserCallError
    ? Response.json({ error: error.message }, { status: error.status })
    : Response.json({ error: unreachable }, { status: 502 });
}
