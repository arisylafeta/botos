import {
  type BrowserApiState,
  type BrowserState,
  browserComputerPaths,
  type LauncherState,
  type Narration,
  type RealBrowser,
} from "@openbot/shared/openbot-browser";
import type {
  RecorderActivity,
  RecorderConnection,
} from "@openbot/shared/recorder-api";
import type { ReportingConnection } from "../recorder/connections";
import { personBrowserId, personBrowserInstallId } from "./person";
import {
  ACTIVITY_STALE_MS,
  BROWSER_SENTENCES,
  BrowserCallError,
  type BrowserRouteDeps,
  inBudget,
  STATE_TIMEOUT_MS,
} from "./routes-budget";
import {
  type BrowserAsk,
  holdsBrowserConnection,
  holdsBrowserConnectionIn,
} from "./routes-caller";
import { installedBrowsers } from "./routes-real";

/** A browser's state as the computer reports it, checked for the two fields every answer has. */
export function browserState(value: unknown): BrowserState | null {
  if (typeof value !== "object" || value === null) return null;
  const state = value as Partial<BrowserState>;
  return typeof state.open === "boolean" && Array.isArray(state.tabs)
    ? (value as BrowserState)
    : null;
}

/** Who hears the person, which the window decides: native -> own, screen -> external. */
export function narrationOf(state: BrowserState): Narration | undefined {
  if (state.window === "native") return "own";
  if (state.window === "screen") return "external";
  return state.recorder?.narration;
}

/** The Recorder's report as the contract has it for the browser's narration. */
export function asNarrated(
  recorder: LauncherState,
  narration: Narration,
): LauncherState {
  const { voice, ...rest } = recorder;
  if (narration === "external") return { ...rest, narration };
  return {
    ...rest,
    narration,
    voice: voice ?? (recorder.phase === "idle" ? "off" : "unavailable"),
  };
}

/** The Recorder's report once its connection is gone: signed out, as it reports itself after OpenBot signs it out. */
export function signedOut(recorder: LauncherState): LauncherState {
  const { userId: _revoked, ...rest } = recorder;
  return { ...rest, connected: false };
}

/**
 * Whether the Recorder reaches OpenBot at `openbotUrl`, compared as origins.
 */
export function reachesAt(
  recorder: LauncherState,
  openbotUrl: string,
): boolean {
  if (recorder.openbotUrl === undefined) return false;
  try {
    return new URL(recorder.openbotUrl).origin === new URL(openbotUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Whether the Recorder in this browser holds the connection `connectionId` for `userId`, at `openbotUrl`, with the
 * narration its window wants: then it is kept rather than made again (`connectNow`).
 */
export function keeps(
  state: BrowserState,
  connectionId: string,
  userId: string,
  openbotUrl: string,
): boolean {
  const recorder = state.recorder;
  return (
    recorder?.connected === true &&
    recorder.userId === userId &&
    recorder.connectionId === connectionId &&
    reachesAt(recorder, openbotUrl) &&
    recorder.narration === narrationOf(state)
  );
}

/** A Recorder's own report as the red dot reads it: what it is recording, and nothing of how it hears the person. */
function activityOf(recorder: LauncherState): RecorderActivity {
  return {
    phase: recorder.phase,
    ...(recorder.recordingId ? { recordingId: recorder.recordingId } : {}),
    ...(recorder.title !== undefined ? { title: recorder.title } : {}),
    ...(recorder.startedAt ? { startedAt: recorder.startedAt } : {}),
    actions: recorder.actions,
  };
}

/**
 * What the person's Recorders are doing, for the Browser button's red dot (`BrowserApiState.activity`): the newest
 * report from any of their live connections no older than {@link ACTIVITY_STALE_MS} that is recording, or the
 * OpenBot browser's own Recorder as its computer reported it just now. Undefined while nothing records.
 */
export function newestActivity(input: {
  reports: readonly ReportingConnection[];
  /** The OpenBot browser's install id, and its Recorder as its computer reported it just now (none: it is closed). */
  browser?: { installId: string; recorder?: LauncherState };
  now: number;
}): RecorderActivity | undefined {
  const live = input.browser?.recorder;
  if (live && live.phase !== "idle") return activityOf(live);
  let newest: { activity: RecorderActivity; at: number } | undefined;
  for (const report of input.reports) {
    const { activity, activityAt } = report;
    if (!activity || !activityAt || activity.phase === "idle") continue;
    if (input.browser && report.installId === input.browser.installId) continue;
    const at = activityAt.getTime();
    if (input.now - at > ACTIVITY_STALE_MS) continue;
    if (!newest || at > newest.at) newest = { activity, at };
  }
  return newest?.activity;
}

/**
 * State querying and view shaping helpers shared by the person's browser routes.
 */
export function createBrowserStateHelpers(
  deps: Pick<
    BrowserRouteDeps,
    "computers" | "note" | "recorder" | "singleUser"
  >,
  ask: BrowserAsk,
) {
  const notAnswering = deps.singleUser
    ? BROWSER_SENTENCES.notAnsweringSingleUser
    : BROWSER_SENTENCES.notAnswering;

  const where = (): Pick<BrowserApiState, "available" | "shows" | "note"> => ({
    ...(deps.computers
      ? { available: true, shows: deps.computers.shows }
      : { available: false }),
    ...(deps.note ? { note: deps.note } : {}),
  });

  const unavailable = deps.note ?? BROWSER_SENTENCES.unavailable;

  const closed = (computerId: string): BrowserApiState => ({
    ...where(),
    computerId,
    open: false,
    tabs: [],
  });

  const view = async (
    userId: string,
    state: BrowserState,
    live?: readonly RecorderConnection[],
  ): Promise<BrowserApiState> => {
    const narration = narrationOf(state);
    const recorder = state.recorder;
    const revoked =
      recorder?.connected === true &&
      !(live
        ? holdsBrowserConnectionIn(live, userId)
        : await holdsBrowserConnection(deps.recorder.connections, userId));
    const reported = recorder && revoked ? signedOut(recorder) : recorder;
    return {
      ...state,
      ...(reported
        ? {
            recorder: narration ? asNarrated(reported, narration) : reported,
          }
        : {}),
      ...where(),
      computerId: personBrowserId(userId),
      ...(narration ? { narration } : {}),
    };
  };

  async function askState(
    base: string,
    computerId: string,
  ): Promise<{ state: BrowserState } | "silent" | "failed"> {
    try {
      const answer = await ask(base, computerId, browserComputerPaths.state, {
        timeoutMs: STATE_TIMEOUT_MS,
        // The browser not answering, which the computer logs once when it stops; the page asks every second.
        answers: 504,
        // Bounded by its own timeout, which the request is kept open for past its budget.
        pastBudget: true,
      });
      if (answer.status === 504) return "silent";
      const state = answer.status === 200 ? browserState(answer.body) : null;
      return state ? { state } : "failed";
    } catch (error) {
      return error instanceof BrowserCallError && error.status === 504
        ? "silent"
        : "failed";
    }
  }

  const silent = (computerId: string): BrowserApiState => ({
    ...closed(computerId),
    problem: notAnswering,
  });

  async function askComputer(
    computerId: string,
    real: boolean,
  ): Promise<{
    state: BrowserState | null;
    silent: boolean;
    browsers: RealBrowser[];
  }> {
    const computers = deps.computers;
    const none = { state: null, silent: false, browsers: [] };
    if (!computers) return none;
    let base: string;
    try {
      if (!(await computers.running(computerId))) return none;
      base = await inBudget(computers.locate(computerId), "locate");
    } catch {
      return none;
    }
    const [asked, browsers] = await Promise.all([
      askState(base, computerId),
      real ? installedBrowsers(ask, base, computerId) : [],
    ]);
    return {
      state: typeof asked === "object" ? asked.state : null,
      silent: asked === "silent",
      browsers,
    };
  }

  async function currentState(userId: string): Promise<BrowserApiState> {
    const computerId = personBrowserId(userId);
    const asked = await askComputer(computerId, false);
    if (asked.silent) return silent(computerId);
    return asked.state ? view(userId, asked.state) : closed(computerId);
  }

  async function apiState(userId: string): Promise<BrowserApiState> {
    const computerId = personBrowserId(userId);
    if (!deps.computers) return closed(computerId);
    const native = deps.computers.shows === "native";
    const [reports, asked] = await Promise.all([
      deps.recorder.connections.reporting(userId),
      askComputer(computerId, native),
    ]);
    const state = asked.silent
      ? silent(computerId)
      : asked.state
        ? await view(userId, asked.state, reports)
        : closed(computerId);
    const activity = newestActivity({
      reports,
      now: Date.now(),
      ...(asked.state
        ? {
            browser: {
              installId: personBrowserInstallId(computerId),
              ...(asked.state.recorder
                ? { recorder: asked.state.recorder }
                : {}),
            },
          }
        : {}),
    });
    return {
      ...state,
      ...(native
        ? {
            real: {
              connected: reports.some(
                (connection) => connection.via === "desktop",
              ),
              browsers: asked.browsers,
            },
          }
        : {}),
      ...(activity ? { activity } : {}),
    };
  }

  return {
    notAnswering,
    where,
    unavailable,
    closed,
    view,
    askState,
    silent,
    askComputer,
    currentState,
    apiState,
  };
}

export type BrowserStateHelpers = ReturnType<typeof createBrowserStateHelpers>;
