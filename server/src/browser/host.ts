import {
  type BrowserWindow,
  isPersonBrowserId,
} from "@openbot/shared/openbot-browser";
import {
  botSeat,
  type ComputerKey,
  type ComputerSeat,
} from "../computer/computer-key";
import { computerTokenOf } from "../computer/computer-token";
import type { ComputerGateway } from "../computer/gateway";
import {
  type EgressPolicy,
  pushEgressPolicy,
} from "../computer/policy-network";
import { type ComputerProvider, ProviderError } from "../computer/provider";
import type { Edition } from "../edition";
import type { BrowserComputers, BrowserRouteDeps } from "./routes";

export const SHARED_COMPUTER =
  "This Supabots can't open a browser of your own, because its Bots share one computer.";

/** Refusal reason when a person's own browser cannot run on a multi-user shared computer, or null. */
export function personBrowserRefusal(
  provider: Pick<ComputerProvider, "isolation"> | undefined,
  browserUrl: string | undefined,
  edition: Edition = "team",
): string | null {
  if (browserUrl || !provider || edition === "personal") return null;
  return provider.isolation === "shared" ? SHARED_COMPUTER : null;
}

export const SHARED_COMPUTER_RECORD =
  "This Supabots can't record in a Bot's browser, because its Bots share one computer.";

/** Refusal reason when recording in a Bot's browser is disallowed on a shared computer, or null. */
export function botRecordRefusal(
  provider: Pick<ComputerProvider, "isolation"> | undefined,
  edition: Edition = "team",
): string | null {
  if (!provider || edition === "personal") return null;
  return provider.isolation === "shared" ? SHARED_COMPUTER_RECORD : null;
}

/** Resolves browser route computer backing or refusal note from provider isolation rules. */
export function personBrowserPlace(input: {
  provider: Pick<ComputerProvider, "isolation"> | undefined;
  browserUrl: string | undefined;
  edition?: Edition;
  computers: () => BrowserComputers;
}): Pick<BrowserRouteDeps, "computers" | "note"> {
  const refusal = personBrowserRefusal(
    input.provider,
    input.browserUrl,
    input.edition,
  );
  return refusal ? { note: refusal } : { computers: input.computers() };
}

/** Wraps a computer provider to route or refuse person-browser seats per host/isolation rules. */
export function withPersonBrowsers(
  provider: ComputerProvider,
  browserUrl: string | undefined,
  edition: Edition = "team",
): ComputerProvider {
  const refusal = personBrowserRefusal(provider, browserUrl, edition);
  if (refusal)
    return Object.assign(Object.create(provider) as ComputerProvider, {
      locate: (seat: ComputerSeat) =>
        isPersonBrowserId(seat.botId)
          ? Promise.reject(new ProviderError(refusal))
          : provider.locate(seat),
      status: (seat: ComputerSeat) =>
        isPersonBrowserId(seat.botId)
          ? Promise.resolve({ botId: seat.botId, state: "absent" as const })
          : provider.status(seat),
      sessionOf: async (seat: ComputerSeat) =>
        isPersonBrowserId(seat.botId) ? undefined : provider.sessionOf?.(seat),
    });
  if (!browserUrl) return provider;
  return Object.assign(Object.create(provider) as ComputerProvider, {
    locate: (seat: ComputerSeat) =>
      isPersonBrowserId(seat.botId)
        ? Promise.resolve(browserUrl)
        : provider.locate(seat),
    status: (seat: ComputerSeat) =>
      isPersonBrowserId(seat.botId)
        ? Promise.resolve({ botId: seat.botId, state: "ready" as const })
        : provider.status(seat),
    sessionOf: async (seat: ComputerSeat) =>
      isPersonBrowserId(seat.botId) ? undefined : provider.sessionOf?.(seat),
    tokenFor: (key: ComputerKey, deploymentToken: string) =>
      key.kind === "bot" && isPersonBrowserId(key.botId)
        ? deploymentToken
        : (computerTokenOf(provider, key, deploymentToken) ?? deploymentToken),
  });
}

export function personBrowserShows(
  browserUrl: string | undefined,
): BrowserWindow {
  return browserUrl ? "native" : "screen";
}

export function gatewayBrowserComputers(
  gateway: Pick<ComputerGateway, "locate" | "status" | "tokenFor">,
  browserUrl: string | undefined,
): BrowserComputers {
  return {
    shows: personBrowserShows(browserUrl),
    locate: (computerId) => gateway.locate(botSeat(computerId)),
    tokenFor: (computerId) => gateway.tokenFor(botSeat(computerId)),
    running: async (computerId) =>
      (await gateway.status(botSeat(computerId))).state === "ready",
  };
}

const REPUSH_MS = 30_000;

/** Direct host-side browser computer adapter with periodic egress policy push. */
export function directBrowserComputers(input: {
  browserUrl: string;
  token?: string;
  policy: EgressPolicy;
  fetchImpl?: typeof fetch;
}): BrowserComputers {
  const pushed = new Map<string, number>();
  return {
    shows: personBrowserShows(input.browserUrl),
    locate: async (computerId) => {
      const last = pushed.get(computerId);
      if (last === undefined || Date.now() - last >= REPUSH_MS) {
        try {
          await pushEgressPolicy(input.browserUrl, computerId, input.policy, {
            ...(input.token ? { token: input.token } : {}),
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          pushed.set(computerId, Date.now());
        } catch (error) {
          console.warn(
            JSON.stringify({
              type: "egress-policy-push-on-wake-failed",
              botId: computerId,
              note: "The computer refuses its network connections until a policy reaches it.",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      }
      return input.browserUrl;
    },
    tokenFor: () => input.token,
    running: async () => true,
  };
}
