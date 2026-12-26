import {
  DEFAULT_EGRESS_DESTINATIONS,
  type EgressPolicy,
  type EgressRule,
  egressDecision,
  needsResolution,
  parseEgressRules,
} from "@openbot/shared/egress";
import type { NetworkPolicyRow } from "../admin/capability-types";
import type { WebBotAuth } from "../web-bot-auth";
import { type ComputerSeat, computerKeyText, seatText } from "./computer-key";
import { computerTokenOf } from "./computer-token";
import type { ComputerLocation, ComputerProvider } from "./provider";

export type { EgressPolicy, EgressRule };
export {
  DEFAULT_EGRESS_DESTINATIONS,
  egressDecision,
  needsResolution,
  parseEgressRules,
};

export const NO_NETWORK_POLICY: EgressPolicy = { mode: "allow_all", rules: [] };

export function effectiveNetworkPolicy(
  rows: readonly NetworkPolicyRow[],
  member: { groups: readonly string[] },
  cloudNetworkAllowed: boolean,
): EgressPolicy & { from: string } {
  if (!cloudNetworkAllowed) {
    return { mode: "deny_all", rules: [], from: "capability" };
  }
  const organization = rows.find((row) => row.scopeKind === "organization");
  if (!organization?.locked) {
    const group = rows
      .filter(
        (row) =>
          row.scopeKind === "group" && member.groups.includes(row.scopeId),
      )
      .sort((a, b) => a.scopeId.localeCompare(b.scopeId))[0];
    if (group) return { ...toPolicy(group), from: `group:${group.scopeId}` };
  }
  if (organization) return { ...toPolicy(organization), from: "organization" };
  return { ...NO_NETWORK_POLICY, from: "none" };
}

function toPolicy(row: NetworkPolicyRow): EgressPolicy {
  const parsed = parseEgressRules(row.rules);
  return parsed.ok
    ? { mode: row.mode, rules: parsed.rules }
    : { mode: "allowlist_only", rules: [] };
}

export type EgressPushReport = {
  pushed: string[];
  failed: { botId: string; reason: string }[];
};

export class ComputerNotAnswering extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ComputerNotAnswering";
  }
}

export async function botsOn(
  computer: ComputerLocation,
  options: { token?: string; fetchImpl: typeof fetch },
): Promise<string[]> {
  if (computer.botId) return [computer.botId];
  if (computer.key.kind === "bot") return [computer.key.botId];
  const response = await options.fetchImpl(
    `${(computer.url ?? "").replace(/\/$/, "")}/computers`,
    {
      headers: options.token
        ? { "x-openbot-computer-token": options.token }
        : {},
      signal: AbortSignal.timeout(5_000),
    },
  );
  if (!response.ok) throw new Error(`the computer answered ${response.status}`);
  const body = (await response.json().catch(() => null)) as {
    computers?: { botId?: unknown }[];
  } | null;
  return [
    ...new Set(
      (body?.computers ?? []).flatMap((seat) =>
        typeof seat.botId === "string" ? [seat.botId] : [],
      ),
    ),
  ];
}

export async function pushEgressPolicies(options: {
  provider: ComputerProvider;
  token?: string;
  policyForBot: (botId: string) => Promise<EgressPolicy>;
  webBotAuth?: WebBotAuth;
  fetchImpl?: typeof fetch;
}): Promise<EgressPushReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const report: EgressPushReport = { pushed: [], failed: [] };
  const computers = await options.provider.list();
  const everySeat = options.provider.isolation === "shared";
  const done = new Set<string>();
  for (const computer of computers) {
    if (!computer.url || (!everySeat && computer.status !== "running"))
      continue;
    const token = computerTokenOf(
      options.provider,
      computer.key,
      options.token,
    );
    let bots: string[];
    try {
      bots = await botsOn(computer, {
        ...(token ? { token } : {}),
        fetchImpl,
      });
    } catch (error) {
      report.failed.push({
        botId: computerKeyText(computer.key),
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    for (const botId of bots) {
      const once = `${computer.url}|${botId}`;
      if (done.has(once)) continue;
      done.add(once);
      try {
        const policy = await options.policyForBot(botId);
        await pushEgressPolicy(computer.url, botId, policy, {
          ...(token ? { token } : {}),
          ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
          fetchImpl,
        });
        report.pushed.push(botId);
      } catch (error) {
        report.failed.push({
          botId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return report;
}

export async function pushEgressPolicy(
  url: string,
  botId: string,
  policy: EgressPolicy,
  options: {
    token?: string;
    webBotAuth?: WebBotAuth;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<void> {
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(
      `${url.replace(/\/$/, "")}/egress-policy`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-bot-id": botId,
          ...(options.token
            ? { "x-openbot-computer-token": options.token }
            : {}),
        },
        body: JSON.stringify({
          policy: { mode: policy.mode, rules: policy.rules },
          ...(options.webBotAuth
            ? {
                webBotAuth: {
                  agent: options.webBotAuth.agent,
                  jwk: options.webBotAuth.privateJwk,
                },
              }
            : {}),
        }),
        signal: AbortSignal.timeout(5_000),
      },
    );
  } catch (error) {
    throw new ComputerNotAnswering(
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!response.ok) throw new Error(`the computer answered ${response.status}`);
}

export const EGRESS_DELIVERY_QUIET_MS = 5 * 60_000;
const RETRY_FIRST_MS = 1_000;
const RETRY_LAST_MS = 16_000;

export type EgressDeliveryClock = {
  quietMs?: number;
  now?: () => number;
  later?: (run: () => void, ms: number) => () => void;
  note?: (line: string) => void;
  report?: (line: string) => void;
};

function laterUnref(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  (timer as { unref?: () => void }).unref?.();
  return () => clearTimeout(timer);
}

function failureStreak(
  lines: { waiting: string; failed: string; landed: string },
  notes: { waiting: string; failed: string },
  clock: Required<
    Pick<EgressDeliveryClock, "quietMs" | "now" | "note" | "report">
  >,
) {
  let since: number | undefined;
  let reported = false;
  return {
    failed(fields: Record<string, unknown>) {
      if (since === undefined) {
        since = clock.now();
        clock.note(
          JSON.stringify({
            type: lines.waiting,
            ...fields,
            note: notes.waiting,
          }),
        );
        return;
      }
      if (reported || clock.now() - since < clock.quietMs) return;
      reported = true;
      clock.report(
        JSON.stringify({
          type: lines.failed,
          ...fields,
          failingForMinutes: Math.round((clock.now() - since) / 60_000),
          note: notes.failed,
        }),
      );
    },
    landed(fields: Record<string, unknown>) {
      if (since === undefined) return;
      clock.note(
        JSON.stringify({
          type: lines.landed,
          ...fields,
          waitedSeconds: Math.round((clock.now() - since) / 1_000),
        }),
      );
      since = undefined;
      reported = false;
    },
  };
}

function withDefaults(clock: EgressDeliveryClock) {
  return {
    quietMs: clock.quietMs ?? EGRESS_DELIVERY_QUIET_MS,
    now: clock.now ?? Date.now,
    later: clock.later ?? laterUnref,
    note: clock.note ?? ((line: string) => console.info(line)),
    report: clock.report ?? ((line: string) => console.error(line)),
  };
}

export function deliverEgressPolicies(
  options: { push: () => Promise<EgressPushReport> } & EgressDeliveryClock,
): { push: () => Promise<void>; stop: () => void } {
  const clock = withDefaults(options);
  const streak = failureStreak(
    {
      waiting: "egress-policy-push-waiting",
      failed: "egress-policy-push-failed",
      landed: "egress-policy-delivered",
    },
    {
      waiting:
        "A computer has not taken its network policy yet, which usually means it is still starting. Supabots pushes again within seconds, and a computer refuses its network connections until its policy arrives.",
      failed:
        "Computers have still not taken their network policies. Supabots keeps pushing every 30 seconds, and a computer refuses its network connections until its policy arrives.",
    },
    clock,
  );
  let retryIn = RETRY_FIRST_MS;
  let cancelRetry: (() => void) | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let stopped = false;

  const once = async () => {
    let report: EgressPushReport | undefined;
    let error: string | undefined;
    try {
      report = await options.push();
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
    }
    if (report && report.failed.length === 0) {
      streak.landed({ pushed: report.pushed });
      retryIn = RETRY_FIRST_MS;
      cancelRetry?.();
      cancelRetry = undefined;
      return;
    }
    streak.failed(
      report ? { pushed: report.pushed, failed: report.failed } : { error },
    );
    if (stopped || cancelRetry || retryIn > RETRY_LAST_MS) return;
    const wait = retryIn;
    retryIn *= 2;
    cancelRetry = clock.later(() => {
      cancelRetry = undefined;
      void push();
    }, wait);
  };

  const push = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await once();
        } while (again && !stopped);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  return {
    push,
    stop: () => {
      stopped = true;
      cancelRetry?.();
      cancelRetry = undefined;
    },
  };
}

export function policyPusher(options: {
  locate: (botId: string) => Promise<string>;
  policyForBot: (
    botId: string,
  ) => Promise<EgressPolicy | undefined> | undefined;
  token?: string;
  webBotAuth?: WebBotAuth;
  fetchImpl?: typeof fetch;
}): (botId: string) => Promise<void> {
  return async (botId) => {
    const policy = await options.policyForBot(botId);
    if (!policy) return;
    await pushEgressPolicy(await options.locate(botId), botId, policy, {
      ...(options.token ? { token: options.token } : {}),
      ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  };
}

const UNKNOWN_RUN_REPUSH_MS = 30_000;

export function withPolicyPushOnWake(
  provider: ComputerProvider,
  options: {
    policyForBot: (
      botId: string,
    ) => Promise<EgressPolicy | undefined> | undefined;
    token?: string;
    webBotAuth?: WebBotAuth;
    fetchImpl?: typeof fetch;
  },
): ComputerProvider {
  const pushed = new Map<string, { run: string | undefined; at: number }>();
  const clock = withDefaults({ report: (line) => console.warn(line) });
  const unanswered = new Map<string, ReturnType<typeof failureStreak>>();
  const streakAt = (url: string) => {
    let streak = unanswered.get(url);
    if (!streak) {
      streak = failureStreak(
        {
          waiting: "egress-policy-push-on-wake-waiting",
          failed: "egress-policy-push-on-wake-failed",
          landed: "egress-policy-push-on-wake-delivered",
        },
        {
          waiting:
            "The computer is not answering yet. The Bot's network policy goes ahead of its next action, and the computer refuses the Bot's network connections until it arrives.",
          failed:
            "The computer refuses its network connections until a policy reaches it.",
        },
        clock,
      );
      unanswered.set(url, streak);
    }
    return streak;
  };
  const ensure = async (seat: ComputerSeat, url: string) => {
    const botId = seat.botId;
    const id = seatText(seat);
    const run = await provider.sessionOf?.(seat).catch(() => undefined);
    const last = pushed.get(id);
    if (
      last &&
      (run !== undefined
        ? last.run === run
        : Date.now() - last.at < UNKNOWN_RUN_REPUSH_MS)
    )
      return;
    try {
      const policy = await options.policyForBot(botId);
      if (!policy) return;
      const token = computerTokenOf(provider, seat.key, options.token);
      await pushEgressPolicy(url, botId, policy, {
        ...(token ? { token } : {}),
        ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      pushed.set(id, { run, at: Date.now() });
      unanswered.get(url)?.landed({ botId });
      unanswered.delete(url);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof ComputerNotAnswering) {
        streakAt(url).failed({ botId, error: reason });
        return;
      }
      console.warn(
        JSON.stringify({
          type: "egress-policy-push-on-wake-failed",
          botId,
          note: "The computer refuses its network connections until a policy reaches it.",
          error: reason,
        }),
      );
    }
  };
  return Object.assign(Object.create(provider) as ComputerProvider, {
    locate: async (seat: ComputerSeat) => {
      const url = await provider.locate(seat);
      await ensure(seat, url);
      return url;
    },
    forgetPushedPolicies: () => pushed.clear(),
  });
}
