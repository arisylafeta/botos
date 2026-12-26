/** Hourly attention-ping delivery, gating, and leased queue draining for proactive check-ins. */
import type { WorkQueue } from "../work/queue";
import type {
  AttentionDelivery,
  AttentionPing,
  ProactiveRunTrigger,
  ProactiveSkipReason,
} from "./contracts";
import type { CheckInApp } from "./scope-types";
import type { ProactiveStore } from "./store";
import type { ProactiveSetting } from "./types";

const UNOFFERED_AFTER_MS = 60_000;
const PINGS_PER_PASS = 20;

export const logged = (type: string) => (error: unknown) =>
  console.error(
    JSON.stringify({
      type,
      error: error instanceof Error ? error.name : "UnknownError",
      timestamp: new Date().toISOString(),
    }),
  );

export function createCheckInPinger(deps: {
  store: Pick<ProactiveStore, "pings">;
  attention: AttentionDelivery;
  allowed(ownerUserId: string): Promise<boolean>;
}) {
  async function offer(ping: AttentionPing) {
    await deps.attention.notifyAttention(ping);
    await deps.store.pings.markOffered(ping.pingId);
  }

  async function ping(ownerUserId: string) {
    const written = await deps.store.pings.take(ownerUserId);
    if (written) await offer(written);
    return written;
  }

  async function tryPing(ownerUserId: string) {
    if (!(await deps.allowed(ownerUserId))) return null;
    return ping(ownerUserId);
  }

  /** Re-offers unoffered pings and drains up to `PINGS_PER_PASS` allowed waiting owners. */
  async function pingPass() {
    for (const pending of await deps.store.pings.unoffered(UNOFFERED_AFTER_MS))
      await offer(pending).catch(logged("proactive-ping-error"));
    const tried: string[] = [];
    let pinged = 0;
    while (pinged < PINGS_PER_PASS) {
      const people = await deps.store.pings.waiting(PINGS_PER_PASS, tried);
      if (people.length === 0) return;
      for (const ownerUserId of people) {
        tried.push(ownerUserId);
        const may = await deps.allowed(ownerUserId).catch((error: unknown) => {
          logged("proactive-ping-error")(error);
          return false;
        });
        if (!may) continue;
        pinged += 1;
        await ping(ownerUserId).catch(logged("proactive-ping-error"));
        if (pinged >= PINGS_PER_PASS) return;
      }
    }
  }

  return { offer, ping, tryPing, pingPass };
}

/** Pre-model gating and skip recording shared by scheduled check-ins and Run now. */
export function createCheckInGate(deps: {
  store: Pick<
    ProactiveStore,
    "personOff" | "paused" | "runsToday" | "recordRun" | "skipRun"
  >;
  allowed(ownerUserId: string): Promise<boolean>;
  dailyRuns(agentId: string): Promise<number>;
  resolveScope(
    ownerUserId: string,
    channelId: string,
    agentId: string,
  ): Promise<unknown>;
  readableApps?(ownerUserId: string, agentId: string): Promise<CheckInApp[]>;
}) {
  async function gateOf(
    setting: ProactiveSetting,
  ): Promise<{ skip: ProactiveSkipReason } | { apps: CheckInApp[] }> {
    if (await deps.store.personOff(setting.ownerUserId))
      return { skip: "off_person" };
    if (await deps.store.paused(setting.ownerUserId, setting.agentId))
      return { skip: "paused" };
    if (!(await deps.allowed(setting.ownerUserId)))
      return { skip: "off_admin" };
    if (
      (await deps.store.runsToday(setting.ownerUserId, setting.agentId)) >=
      (await deps.dailyRuns(setting.agentId))
    )
      return { skip: "capped" };
    if (
      !(await deps.resolveScope(
        setting.ownerUserId,
        setting.channelId,
        setting.agentId,
      ))
    )
      return { skip: "unreachable" };
    if (!deps.readableApps) return { apps: [] };
    const apps = await deps.readableApps(setting.ownerUserId, setting.agentId);
    return apps.length === 0 ? { skip: "no_sources" } : { apps };
  }

  async function skip(
    setting: ProactiveSetting,
    runId: string,
    trigger: ProactiveRunTrigger,
    reason: ProactiveSkipReason,
  ) {
    if (reason === "unreachable")
      await deps.store.recordRun(
        setting.id,
        "error",
        "This Bot or its conversation is no longer available to you, so it didn't check in.",
      );
    await deps.store.skipRun({ id: runId, setting, trigger, reason });
  }

  return { gateOf, skip };
}

/** Claims one work item, renews its lease while running, and finishes or releases it. */
export async function drainLeasedWork(
  deps: { queue: WorkQueue; owner: string; leaseMs: number },
  kind: string,
  work: (
    payload: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<void>,
): Promise<boolean> {
  const [item] = await deps.queue.claim({
    kind,
    owner: deps.owner,
    leaseMs: deps.leaseMs,
    limit: 1,
    maxAttempts: 1,
  });
  if (!item) return false;
  const controller = new AbortController();
  const renew = setInterval(() => {
    void deps.queue
      .renew({
        kind,
        key: item.key,
        owner: deps.owner,
        leaseMs: deps.leaseMs,
      })
      .then(
        (kept) => {
          if (!kept) controller.abort();
        },
        () => controller.abort(),
      );
  }, deps.leaseMs / 3);
  renew.unref?.();
  try {
    await work(item.payload, controller.signal);
    await deps.queue.finish({ kind, key: item.key, owner: deps.owner });
  } catch (error) {
    await deps.queue.release({
      kind,
      key: item.key,
      owner: deps.owner,
      delayMs: 60_000,
      reason: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    clearInterval(renew);
  }
  return true;
}
