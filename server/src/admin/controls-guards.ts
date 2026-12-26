import { eq } from "drizzle-orm";
import { type AuditStore, recordAuditEvent } from "../audit";
import { agents } from "../db/schema";
import type { ProactiveAdmin } from "../proactive/contracts";
import { scrubCommand } from "../telemetry/scrub";
import { capabilityRefusal } from "./capabilities";
import {
  DEFAULT_CAPABILITIES,
  DEFAULT_ENTERPRISE_SETTINGS,
} from "./capability-types";
import { builtInModelFor, normalizedServerAddress } from "./controls-eval";
import { getControlsRuntime } from "./controls-state";

export function mcpAddressRefusal(url: string): string | null {
  const controls = getControlsRuntime();
  if (!controls) return null;
  const snapshot = controls.snapshot();
  if (!snapshot) {
    return "Supabots' admin controls haven't loaded yet, so no server can be added. Try again in a moment.";
  }
  const allowlist = snapshot.settings.mcpAllowlist;
  if (!allowlist.enabled) return null;
  const address = normalizedServerAddress(url);
  const approved = allowlist.servers.some(
    (entry) => address !== null && normalizedServerAddress(entry) === address,
  );
  if (approved) return null;
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return "that server";
    }
  })();
  return `Your admin only allows approved MCP servers, and ${host} isn't one of them. Ask an admin to approve it.`;
}

export async function skillSharingAllowed(): Promise<boolean> {
  return (await getControlsRuntime()?.store.settings())?.skillSharing === true;
}

export function skillSharingInSnapshot(): boolean {
  return getControlsRuntime()?.snapshot()?.settings.skillSharing === true;
}

type DeliveryLike = {
  bind(input: {
    ownerUserId: string;
    transport: string;
    realm: string;
    identity: string;
    channelId?: string | null;
    agentId?: string | null;
  }): Promise<{ id: string }>;
  removeBinding(owner: string, id: string): Promise<void>;
};

export function guardDeliveryStore<T extends DeliveryLike>(
  store: T,
  auditStore: AuditStore,
  refuse: (message: string) => Error,
): T {
  const bind = store.bind.bind(store);
  const removeBinding = store.removeBinding.bind(store);
  store.bind = (async (input: Parameters<T["bind"]>[0]) => {
    const chat = input.transport === "slack" || input.transport === "teams";
    const controls = getControlsRuntime();
    if (controls && chat) {
      let allowed = false;
      try {
        allowed = await controls.capabilityFor(input.ownerUserId, "slackTeams");
      } catch {
        allowed = false;
      }
      if (!allowed) throw refuse(capabilityRefusal("slackTeams"));
    }
    const bound = await bind(input);
    await recordAuditEvent(auditStore, {
      eventType: "delivery.linked",
      targetType: "delivery_binding",
      targetId: bound.id,
      actorUserId: input.ownerUserId,
      payload: {
        transport: input.transport,
        realm: input.realm,
        channelId: input.channelId ?? null,
        agentId: input.agentId ?? null,
        ...(chat ? { identity: input.identity } : {}),
      },
    }).catch(() => undefined);
    return bound;
  }) as T["bind"];
  store.removeBinding = (async (owner: string, id: string) => {
    await removeBinding(owner, id);
    await recordAuditEvent(auditStore, {
      eventType: "delivery.unlinked",
      targetType: "delivery_binding",
      targetId: id,
      actorUserId: owner,
      payload: {},
    }).catch(() => undefined);
  }) as T["removeBinding"];
  return store;
}

type HostAccessLike = {
  requestFolderGrant(input: {
    actorId: string;
    botId: string;
    botName: string;
    writable?: boolean;
  }): Promise<unknown>;
  callHost(
    input: {
      actorId: string;
      botId: string;
      kind: string;
      command?: string;
    },
    hooks?: { onDispatch?: () => Promise<void> },
  ): Promise<unknown>;
};

export function guardHostAccess<T extends HostAccessLike>(
  broker: T,
  refuse: (message: string) => Error,
): T {
  const requestFolderGrant = broker.requestFolderGrant.bind(broker);
  const callHost = broker.callHost.bind(broker);
  const allowed = async (actorId: string) => {
    const controls = getControlsRuntime();
    if (!controls) return true;
    try {
      return (
        (await controls.capabilityFor(actorId, "useBots")) &&
        (await controls.capabilityFor(actorId, "localComputer"))
      );
    } catch {
      return false;
    }
  };
  broker.requestFolderGrant = (async (
    input: Parameters<T["requestFolderGrant"]>[0],
  ) => {
    if (!(await allowed(input.actorId)))
      throw refuse(capabilityRefusal("localComputer"));
    return requestFolderGrant(input);
  }) as T["requestFolderGrant"];
  broker.callHost = (async (
    input: Parameters<T["callHost"]>[0],
    hooks?: Parameters<T["callHost"]>[1],
  ) => {
    if (!(await allowed(input.actorId)))
      throw refuse(capabilityRefusal("localComputer"));
    const controls = getControlsRuntime();
    const record = (outcome: string) => {
      if (input.kind !== "run_command" || !input.command) return;
      if (!controls?.snapshot()?.settings.actionRecording) return;
      void controls.store
        .recordAction({
          surface: "local",
          botId: input.botId,
          actorUserId: input.actorId,
          toolName: "host/run_command",
          command: scrubCommand(input.command),
          outcome,
        })
        .catch(() => undefined);
    };
    try {
      const result = await callHost(input, hooks);
      record("allowed");
      return result;
    } catch (error) {
      record("failed");
      throw error;
    }
  }) as T["callHost"];
  return broker;
}

type RoutineLike = {
  create(input: {
    ownerUserId: string;
    agentId?: string;
    channelId?: string;
    cron?: string;
    timezone?: string;
  }): Promise<{ id: string }>;
  update(ownerUserId: string, id: string, patch: object): Promise<unknown>;
  remove(ownerUserId: string, id: string): Promise<void>;
  setEnabled(ownerUserId: string, id: string, enabled: boolean): Promise<void>;
};

export function auditRoutineStore<T extends RoutineLike>(
  store: T,
  auditStore: AuditStore,
): T {
  const create = store.create.bind(store);
  const update = store.update.bind(store) as (
    ...args: unknown[]
  ) => Promise<unknown>;
  const remove = store.remove.bind(store);
  const setEnabled = store.setEnabled.bind(store);
  const write = (input: Parameters<typeof recordAuditEvent>[1]) =>
    recordAuditEvent(auditStore, input).catch(() => undefined);

  store.create = (async (input: Parameters<T["create"]>[0]) => {
    const routine = await create(input);
    await write({
      eventType: "routine.created",
      targetType: "routine",
      targetId: routine.id,
      actorUserId: input.ownerUserId,
      payload: {
        agentId: input.agentId ?? null,
        channelId: input.channelId ?? null,
        cron: input.cron ?? null,
        timezone: input.timezone ?? null,
      },
    });
    return routine;
  }) as T["create"];
  store.update = (async (...args: unknown[]) => {
    const result = await update(...args);
    const [ownerUserId, id, changes] = args as [unknown, unknown, unknown];
    await write({
      eventType: "routine.updated",
      targetType: "routine",
      ...(typeof id === "string" ? { targetId: id } : {}),
      ...(typeof ownerUserId === "string" ? { actorUserId: ownerUserId } : {}),
      payload: {
        changed:
          changes && typeof changes === "object"
            ? Object.keys(changes as object)
            : [],
      },
    });
    return result;
  }) as T["update"];
  store.remove = (async (ownerUserId: string, id: string) => {
    await remove(ownerUserId, id);
    await write({
      eventType: "routine.deleted",
      targetType: "routine",
      targetId: id,
      actorUserId: ownerUserId,
      payload: {},
    });
  }) as T["remove"];
  store.setEnabled = (async (
    ownerUserId: string,
    id: string,
    enabled: boolean,
  ) => {
    await setEnabled(ownerUserId, id, enabled);
    await write({
      eventType: "routine.enabled_changed",
      targetType: "routine",
      targetId: id,
      actorUserId: ownerUserId,
      payload: { enabled },
    });
  }) as T["setEnabled"];
  return store;
}

export async function recordHeadlessUsage(input: {
  ownerUserId: string;
  agentId: string;
  threadId: string;
  runId: string;
}): Promise<void> {
  const controls = getControlsRuntime();
  if (!controls) return;
  try {
    const [row] = await controls.deps.database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .limit(1);
    const model =
      row?.type === "built_in"
        ? await builtInModelFor(
            controls.deps,
            input.ownerUserId,
            input.threadId,
          )
        : undefined;
    const listed = controls.snapshot()?.settings.modelAllowlist?.enabled;
    await controls.store.recordModelUsage({
      userId: input.ownerUserId,
      agentId: input.agentId,
      threadId: input.threadId,
      runId: input.runId,
      model: model ?? `remote:${input.agentId}`,
      source: model ? "configured" : "unknown",
      allowed: model !== undefined || !listed,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "model-usage-write-failed",
        error: String(error),
      }),
    );
  }
}

export async function headlessTurnRefusal(input: {
  ownerUserId: string;
  agentId: string;
  threadId?: string;
}): Promise<string | null> {
  const controls = getControlsRuntime();
  if (!controls) return null;
  try {
    if (!(await controls.capabilityFor(input.ownerUserId, "useBots")))
      return capabilityRefusal("useBots");
    const allowlist = controls.snapshot()?.settings.modelAllowlist;
    if (!allowlist?.enabled) return null;
    const [row] = await controls.deps.database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .limit(1);
    const model =
      row?.type === "built_in"
        ? await builtInModelFor(
            controls.deps,
            input.ownerUserId,
            input.threadId ?? null,
          )
        : undefined;
    if (!model || allowlist.models.includes(model)) return null;
    await controls.store
      .recordModelUsage({
        userId: input.ownerUserId,
        agentId: input.agentId,
        threadId: input.threadId ?? null,
        runId: null,
        model,
        source: "configured",
        allowed: false,
      })
      .catch(() => undefined);
    await recordAuditEvent(controls.deps.auditStore, {
      eventType: "model.refused",
      targetType: "agent",
      targetId: input.agentId,
      actorUserId: input.ownerUserId,
      payload: { model, source: "configured", headless: true },
    }).catch(() => undefined);
    return `This Bot uses ${model}, which isn't an allowed model. Ask an admin to allow it.`;
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "headless-capability-check-failed",
        agentId: input.agentId,
        error: String(error),
      }),
    );
    return "This deployment's enterprise controls could not be checked, so the Bot did not run.";
  }
}

export const proactiveAdmin: ProactiveAdmin = {
  async proactiveAllowed(ownerUserId) {
    const controls = getControlsRuntime();
    if (!controls) return DEFAULT_CAPABILITIES.proactive;
    return controls
      .capabilityFor(ownerUserId, "proactive")
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            type: "proactive-capability-read-failed",
            userId: ownerUserId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return false;
      });
  },
  async proactiveDailyRuns(_agentId) {
    const controls = getControlsRuntime();
    if (!controls) return DEFAULT_ENTERPRISE_SETTINGS.proactiveDailyRuns;
    return controls.store
      .settings()
      .then((settings) => settings.proactiveDailyRuns)
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            type: "proactive-daily-runs-read-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return 0;
      });
  },
};
