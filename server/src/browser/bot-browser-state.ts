import { createHash } from "node:crypto";
import {
  BOT_BROWSER_VIA,
  type BotBrowserApiState,
  type BotBrowserState,
} from "@openbot/shared/bot-browser";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import type { Hono } from "hono";
import type { AuditStore } from "../audit";
import type { AppVariables, AuthenticatedActor } from "../auth/guards";
import type { ComputerSeat } from "../computer/computer-key";
import type { ComputerGateway } from "../computer/gateway";
import type { EgressPolicy } from "../computer/policy-network";
import type { RecorderConnectionStore } from "../recorder/connections";
import type { RecorderExtensionDeps } from "../recorder/wiring";
import { recorderOriginRules, withRecorderOrigins } from "./egress";
import {
  BrowserCallError,
  CALL_BUDGET_MS,
  OPEN_BUDGET_MS,
  requestSecondsFor,
  STATE_TIMEOUT_MS,
} from "./routes-budget";

export const BOT_BROWSER_SENTENCES = {
  unreachable: "The Bot's browser could not be reached. Try again.",
  slow: "The Bot's browser is taking too long to answer. The page may still be loading.",
  notSetUp:
    "The Bot's browser can't do that right now. Ask an admin to check Supabots' setup.",
  notSetUpSingleUser:
    "The Bot's browser can't do that right now. Quit Supabots, open it again, and try once more.",
  takeControl: "Take control of the Bot's browser first.",
  alreadyRecording: "A recording is already running in this Bot's browser.",
  nothingRecording: "Nothing is being recorded in this Bot's browser.",
  someoneElses:
    "Someone else is recording in this Bot's browser, so only they can do that.",
  tooMany:
    "Too many recordings were started at once. Wait a few minutes and try again.",
  notConnected: "The Recorder could not be connected. Try again.",
  noPerson: "This person could not be found. Try again.",
  notWeb: "Only web addresses open here.",
  clearedNotFinished:
    "The Bot's browser was cleared, but Supabots couldn't finish. Clear it again.",
} as const;

export const BOT_BROWSER_NO_ADDRESS =
  "This Supabots has no address a browser can reach it at, so the Recorder in a Bot's browser cannot be connected. Set SUPABOTS_PUBLIC_URL to this Supabots' https address.";

export const CONTROL_PATH = "/control";
export const READ_BUDGET_MS = STATE_TIMEOUT_MS;
export const RECORDING_BUDGET_MS = OPEN_BUDGET_MS;
export const BAR_BUDGET_MS = CALL_BUDGET_MS;
export const CLEAR_BUDGET_MS = OPEN_BUDGET_MS;

export const START_TIMEOUT_MS = 90_000;
export const STOP_TIMEOUT_MS = 90_000;
export const START_GRACE_MS = START_TIMEOUT_MS + 30_000;
export const CLEAR_TIMEOUT_MS = 90_000;
const LABEL_CHARS = 80;

export const CLOSED_BOT_BROWSER: BotBrowserState = { open: false, tabs: [] };

const BOT_BROWSER_ROUTE =
  /^\/api\/computers\/[^/]+\/browser\/(recording|tabs|navigate|narration|clear)$/;
const ENDS_A_RECORDING_ROUTE =
  /^\/api\/computers\/[^/]+\/(control\/release|control\/cancel|computers\/stop|computers\/reset)$/;

export function botBrowserRequestSeconds(pathname: string): number | undefined {
  if (ENDS_A_RECORDING_ROUTE.test(pathname))
    return requestSecondsFor(BAR_BUDGET_MS);
  const route = BOT_BROWSER_ROUTE.exec(pathname)?.[1];
  if (!route) return undefined;
  return requestSecondsFor(
    route === "recording"
      ? RECORDING_BUDGET_MS
      : route === "clear"
        ? CLEAR_BUDGET_MS
        : BAR_BUDGET_MS,
  );
}

/** Deterministic 32-hex install id for a Bot's browser Recorder connections. */
export function botBrowserInstallId(botId: string): string {
  return createHash("sha256")
    .update(`${BOT_BROWSER_VIA}:${botId}`)
    .digest("hex")
    .slice(0, 32);
}

export async function heldConnections(
  connections: Pick<RecorderConnectionStore, "atInstall">,
  where: string | Pick<ComputerSeat, "botId" | "key">,
) {
  const botId = typeof where === "string" ? where : where.botId;
  const held = await connections.atInstall(
    botBrowserInstallId(botId),
    BOT_BROWSER_VIA,
  );
  if (typeof where === "string" || where.key.kind !== "person") return held;
  const person = where.key.personId;
  return held.filter((connection) => connection.userId === person);
}

/** Adds Recorder origins to a Bot's egress policy while a Recorder connection is active. */
export function botBrowserNetwork(input: {
  connections: Pick<RecorderConnectionStore, "atInstall">;
  openbotUrls: readonly (string | undefined)[];
  gatewayUrl: string;
}): (botId: string, policy: EgressPolicy) => Promise<EgressPolicy> {
  const rules = recorderOriginRules(input);
  return async (botId, policy) =>
    (await heldConnections(input.connections, botId)).length > 0
      ? withRecorderOrigins(policy, rules)
      : policy;
}

export type BotBrowserRouteDeps = {
  gateway: Pick<
    ComputerGateway,
    | "locate"
    | "status"
    | "browserCleared"
    | "seatFor"
    | "addressOf"
    | "tokenFor"
  >;
  recorder: Pick<
    RecorderExtensionDeps,
    "connections" | "user" | "sealOrganizationSession" | "onConnected"
  >;
  openbotUrl: (requestOrigin: string | undefined) => string | null;
  pushPolicy?: (seat: ComputerSeat) => Promise<void>;
  botName?: (
    actor: AuthenticatedActor,
    botId: string,
  ) => Promise<string | null>;
  auditStore?: AuditStore;
  fetchImpl?: typeof fetch;
  callTimeoutMs?: number;
  budgetMs?: {
    read?: number;
    recording?: number;
    bar?: number;
    clear?: number;
  };
  singleUser?: boolean;
  recordRefused?: string;
};

export type BotBrowser = {
  routes: Hono<{ Variables: AppVariables }>;
  wheelReturned(seat: ComputerSeat): Promise<void>;
  wheelMayHaveReturned(seat: ComputerSeat): Promise<void>;
};

export type Seen = {
  control: ComputerControlState | null;
  state: BotBrowserState | null;
  running: boolean;
  known: boolean;
  slow?: boolean;
};

export function heldBy(control: ComputerControlState | null): string | null {
  return control?.holder === "human" && control.heldBy ? control.heldBy : null;
}

export const ranOut = (error: unknown) =>
  error instanceof BrowserCallError && error.status === 504;

export const answered = (
  said: Pick<Seen, "control" | "state" | "slow">,
): Seen => ({
  ...said,
  running: true,
  known: said.control !== null && said.state !== null,
});

/** Projects Bot browser state for one user, redacting another user's recording details. */
export function viewFor(
  userId: string,
  control: ComputerControlState | null,
  state: BotBrowserState | null,
  recordRefused?: string,
): BotBrowserApiState {
  const {
    recorder: report,
    lastStoppedBy,
    ...shown
  } = state ?? CLOSED_BOT_BROWSER;
  const recordingIsMine = shown.recordingBy === userId;
  const lastIsMine = lastStoppedBy === userId;
  let recorder = report;
  if (report) {
    const {
      userId: connected,
      connectionId,
      recordingId,
      title,
      startedAt,
      lastStopped,
      actions,
      voice,
      ...common
    } = report;
    const shownToThem = recordingIsMine || !shown.recordingBy;
    recorder = {
      ...common,
      actions: shownToThem ? actions : 0,
      ...(shownToThem
        ? {
            ...(connected ? { userId: connected } : {}),
            ...(connectionId ? { connectionId } : {}),
            ...(recordingId ? { recordingId } : {}),
            ...(title ? { title } : {}),
            ...(startedAt ? { startedAt } : {}),
            ...(voice ? { voice } : {}),
          }
        : {}),
      ...(lastIsMine && lastStopped ? { lastStopped } : {}),
    };
  }
  return {
    ...shown,
    ...(recorder ? { recorder } : {}),
    ...(lastIsMine ? { lastStoppedBy } : {}),
    mine: heldBy(control) === userId,
    recordingIsMine,
    ...(recordRefused ? { recordRefused } : {}),
  };
}

export function labelFor(name: string | null): string {
  const suffix = "'s browser";
  const bot = name?.trim();
  return bot
    ? `${bot.slice(0, LABEL_CHARS - suffix.length)}${suffix}`
    : "A Bot's browser";
}
