import type { ComputerKey, ComputerSeat } from "./computer-key";
import type { ComputerStatus } from "./schema";

/** One computer (per-person/isolated) or one Bot seat on the shared computer. */
export type ComputerLocation = {
  key: ComputerKey;
  botId?: string;
  status: "running" | "stopped";
  url?: string;
  startedAt?: string;
  egress?: string | null;
  updateAvailable?: boolean;
};

/** Stop/reset target: a whole computer, or one Bot seat on the shared computer. */
export type ComputerTarget = { key: ComputerKey; botId?: string };

/** Result of moving a computer onto the current image. */
export type ComputerUpdate = {
  updated: boolean;
  wasRunning: boolean;
  from?: string;
  to?: string;
};

export type IsolationDescription = {
  isolation: "off" | "one computer per person" | "one shared computer";
  note: string;
  warning?: string;
};

/** An error from a computer provider. */
export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Describe the isolation that this provider (or lack of provider) gives to Bots. */
export function describeComputerIsolation(
  provider?: ComputerProvider,
): IsolationDescription {
  if (!provider) {
    return {
      isolation: "off",
      note: "The computer feature is off. No computer provider is configured.",
    };
  }
  if (provider.isolation === "per-person") {
    return {
      isolation: "one computer per person",
      note: "Each person gets their own computer, and every Bot they use runs on it, public Bots made by other people included, with its own browser profile and folder. A command one Bot runs can reach anything else on that person's computer. An isolated Bot gets a computer of its own.",
    };
  }
  return {
    isolation: "one shared computer",
    note: "No supervisor is configured, so every person's Bots run on one computer. Each person's Bots keep their own browser profile and folder, so logins are not shared, but a command one Bot runs can read another's files. Set COMPUTER_SUPERVISOR_URL to give each person a computer of their own.",
    warning:
      "Every person's Bots run on one computer. Set COMPUTER_SUPERVISOR_URL for a computer per person.",
  };
}

/** Backend interface giving Bots access to a computer (`per-person` or `shared`). */
export interface ComputerProvider {
  readonly name: string;
  readonly isolation: "per-person" | "shared";
  locate(seat: ComputerSeat): Promise<string>;
  status(seat: ComputerSeat): Promise<ComputerStatus>;
  stop(target: ComputerTarget): Promise<{ wasRunning: boolean }>;
  reset(target: ComputerTarget): Promise<{ cleared: boolean }>;
  list(): Promise<ComputerLocation[]>;
  update?(key: ComputerKey): Promise<ComputerUpdate>;
  warm?(): Promise<void>;
  /** Current container/sandbox run ID for stale-snapshot detection; undefined skips check. */
  sessionOf?(seat: ComputerSeat): Promise<string | undefined>;
  /** Per-computer derived token (absent on shared computer, which uses deployment token). */
  tokenFor?(key: ComputerKey, deploymentToken: string): string;
  /** Clears cached network policy push state so updated policies re-push on next action. */
  forgetPushedPolicies?(): void;
}

/** Headers scoping a request to one Bot/person seat on the shared computer. */
export function sharedSeatHeaders(target: {
  botId: string;
  key: ComputerKey;
}): Record<string, string> {
  return {
    "x-openbot-bot-id": target.botId,
    ...(target.key.kind === "person"
      ? { "x-openbot-person-id": target.key.personId }
      : {}),
  };
}
