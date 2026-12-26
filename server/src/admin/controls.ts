import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import {
  type AuditStore,
  addAuditTap,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../audit";
import { type ComputerKey, computerKeyText } from "../computer/computer-key";
import { setPolicyOverlay } from "../computer/policy";
import {
  deliverEgressPolicies,
  type EgressPolicy,
  effectiveNetworkPolicy,
  pushEgressPolicies,
} from "../computer/policy-network";
import type { ComputerProvider } from "../computer/provider";
import type { Database } from "../db/client";
import { agentProfiles } from "../db/schema";
import { createOtelEventExporter, type EventExporter } from "../telemetry/otel";
import { scrubCommand } from "../telemetry/scrub";
import type { WebBotAuth } from "../web-bot-auth";
import { lastUsedByComputer, runningComputers } from "../work/culler";
import { resolveAllCapabilities, resolveCapability } from "./capabilities";
import type { Capability, Member } from "./capability-types";
import {
  builtInModelFor,
  decideFromSnapshot,
  destinationOf,
  type EnterpriseCheck,
  type EnterpriseSnapshot,
  enterpriseChecks,
  isBreakGlass,
  loadEnterpriseSnapshot,
  loadSnapshot,
  normalizedServerAddress,
  type Snapshot,
} from "./controls-eval";
import {
  auditRoutineStore,
  guardDeliveryStore,
  guardHostAccess,
  headlessTurnRefusal,
  mcpAddressRefusal,
  proactiveAdmin,
  recordHeadlessUsage,
  skillSharingAllowed,
  skillSharingInSnapshot,
} from "./controls-guards";
import { setControlsRuntime } from "./controls-state";
import {
  createEnterpriseStore,
  ENTERPRISE_TOPIC,
  type EnterpriseStore,
} from "./settings-store";

export {
  auditRoutineStore,
  builtInModelFor,
  decideFromSnapshot,
  destinationOf,
  type EnterpriseCheck,
  type EnterpriseSnapshot,
  enterpriseChecks,
  guardDeliveryStore,
  guardHostAccess,
  headlessTurnRefusal,
  isBreakGlass,
  loadEnterpriseSnapshot,
  mcpAddressRefusal,
  normalizedServerAddress,
  proactiveAdmin,
  recordHeadlessUsage,
  skillSharingAllowed,
  skillSharingInSnapshot,
};

export const ACTION_RECORD_RETENTION_DAYS = 90;

export type EnterpriseDeps = {
  database: Database;
  databaseUrl: string;
  auditStore: AuditStore;
  provider?: ComputerProvider;
  computerToken?: string;
  personBrowserPolicy?: EgressPolicy;
  duringRecording?: (
    botId: string,
    policy: EgressPolicy,
  ) => Promise<EgressPolicy>;
  webBotAuth?: WebBotAuth;
  builtInModel?: string;
  pickedModel?: (
    actorId: string,
    threadId: string,
  ) => Promise<string | undefined>;
  people?: {
    revoke: (userId: string, by: string) => Promise<void>;
    retireOwned: (userId: string, by: string) => Promise<void>;
    restore: (userId: string) => Promise<void>;
  };
  initialAdminEmails?: readonly string[];
  recorders?: {
    holders: () => Promise<string[]>;
    signOut: (userId: string, ending: string) => Promise<void>;
  };
  env?: Record<string, string | undefined>;
};

export type EnterpriseControls = {
  store: EnterpriseStore;
  deps: EnterpriseDeps;
  exporter: EventExporter | undefined;
  snapshot: () => Snapshot | undefined;
  refresh: () => Promise<void>;
  capabilityFor: (userId: string, capability: Capability) => Promise<boolean>;
  capabilitiesFor: (userId: string) => Promise<Record<Capability, boolean>>;
  terminateMemberComputers: (
    userId: string,
    by: { id?: string; email: string },
  ) => Promise<{
    stopped: string[];
    failed: { computer: string; reason: string }[];
  }>;
  terminateInactiveComputers: () => Promise<{ stopped: string[] } | null>;
  pushNetworkPolicies: () => Promise<void>;
  policyForBot: (botId: string) => Promise<EgressPolicy>;
  networkMemberFor: (
    botId: string,
  ) => Promise<{ member: Member; cloudNetwork: boolean } | undefined>;
  offboard: (userId: string, by: string) => Promise<void>;
  stop: () => Promise<void>;
};

let installed: EnterpriseControls | undefined;

export function enterpriseControls(): EnterpriseControls | undefined {
  return installed;
}

function commandOf(payload: Record<string, unknown>): string | undefined {
  const command = payload.command;
  return typeof command === "string" && command.trim() ? command : undefined;
}

export async function installEnterpriseControls(
  deps: EnterpriseDeps,
): Promise<EnterpriseControls> {
  if (installed) return installed;
  const store = createEnterpriseStore(deps.database);
  const env = deps.env ?? process.env;
  let snapshot: Snapshot | undefined;

  const refresh = async () => {
    try {
      snapshot = await loadSnapshot(store);
      deps.provider?.forgetPushedPolicies?.();
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "enterprise-controls-refresh-failed",
          error: String(error),
        }),
      );
    }
  };
  await refresh();
  setPolicyOverlay((context) => decideFromSnapshot(snapshot, context));

  const exporter = createOtelEventExporter(env);
  const removeTaps: (() => void)[] = [];
  if (exporter) removeTaps.push(addAuditTap((event) => exporter.emit(event)));

  removeTaps.push(
    addAuditTap((event) => {
      if (!snapshot?.settings.actionRecording) return;
      if (!event.eventType.startsWith("computer.action_")) return;
      const command = commandOf(event.payload);
      if (!command) return;
      const named = event.payload.action ?? event.payload.tool;
      if (typeof named === "string" && named.startsWith("host/")) return;
      const scrubbed = scrubCommand(command);
      const botId =
        typeof event.payload.bot === "string" ? event.payload.bot : null;
      const toolName =
        typeof named === "string" ? named : "computer_run_command";
      const actor =
        event.actorUserId ??
        (typeof event.payload.actor === "string" ? event.payload.actor : null);
      const outcome = event.eventType.replace("computer.action_", "");
      void store
        .recordAction({
          surface: "cloud",
          botId,
          actorUserId: actor,
          toolName,
          command: scrubbed,
          outcome,
        })
        .catch((error) =>
          console.error(
            JSON.stringify({
              type: "action-record-failed",
              error: String(error),
            }),
          ),
        );
      exporter?.emit({
        eventType: "action.recorded",
        targetType: "computer",
        targetId: botId,
        actorUserId: event.actorUserId ?? null,
        initiatorKind: event.initiatorKind,
        initiatorId: event.initiatorId,
        payload: { bot: botId, tool: toolName, command: scrubbed, outcome },
        surface: "bot",
      });
    }),
  );

  const audit = (input: Parameters<typeof recordAuditEvent>[1]) =>
    recordAuditEvent(deps.auditStore, input).catch((error) =>
      console.error(
        JSON.stringify({
          type: "enterprise-audit-failed",
          eventType: input.eventType,
          error: String(error),
        }),
      ),
    );

  const networkMemberFor: EnterpriseControls["networkMemberFor"] = async (
    botId,
  ) => {
    const current = snapshot;
    if (!current) return undefined;
    const [profile] = await deps.database
      .select({ owner: agentProfiles.ownerUserId })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, botId))
      .limit(1);
    const member: Member = profile?.owner
      ? await store.member(profile.owner)
      : { role: "user", groups: [] };
    return {
      member,
      cloudNetwork: resolveCapability(current.rows, member, "cloudNetwork")
        .allowed,
    };
  };

  const policyForBot = async (botId: string): Promise<EgressPolicy> => {
    if (isPersonBrowserId(botId))
      return deps.personBrowserPolicy ?? { mode: "deny_all", rules: [] };
    const current = snapshot;
    const owner = await networkMemberFor(botId);
    if (!current || !owner) return { mode: "deny_all", rules: [] };
    const { from: _from, ...policy } = effectiveNetworkPolicy(
      current.network,
      owner.member,
      owner.cloudNetwork,
    );
    return deps.duringRecording ? deps.duringRecording(botId, policy) : policy;
  };

  const delivery = deliverEgressPolicies({
    push: () =>
      pushEgressPolicies({
        provider: deps.provider as ComputerProvider,
        token: deps.computerToken,
        policyForBot,
        ...(deps.webBotAuth ? { webBotAuth: deps.webBotAuth } : {}),
      }),
  });
  const pushNetworkPolicies = async () => {
    if (!deps.provider) return;
    return delivery.push();
  };

  const ownedBots = async (userId: string) =>
    (
      await deps.database
        .select({ agentId: agentProfiles.agentId })
        .from(agentProfiles)
        .where(eq(agentProfiles.ownerUserId, userId))
    ).map((row) => row.agentId);

  const terminateMemberComputers: EnterpriseControls["terminateMemberComputers"] =
    async (userId, by) => {
      const result = {
        stopped: [] as string[],
        failed: [] as { computer: string; reason: string }[],
      };
      if (!deps.provider) return result;
      const keys: ComputerKey[] = [
        { kind: "person", personId: userId },
        ...(await ownedBots(userId)).map((botId) => ({
          kind: "bot" as const,
          botId,
        })),
      ];
      for (const key of keys) {
        const computer = computerKeyText(key);
        try {
          const { wasRunning } = await deps.provider.stop({ key });
          if (wasRunning) result.stopped.push(computer);
        } catch (error) {
          result.failed.push({
            computer,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      await audit({
        eventType: "computer.terminated",
        targetType: "person",
        targetId: userId,
        ...(by.id ? { actorUserId: by.id } : {}),
        payload: {
          by: by.email,
          stopped: result.stopped,
          failed: result.failed,
          note: "Running Bots stopped; durable disks kept; each Bot gets a fresh computer next session.",
        },
      });
      return result;
    };

  const terminateInactiveComputers = async () => {
    const days = snapshot?.settings.inactiveComputerDays ?? 30;
    if (!deps.provider || days <= 0) return null;
    const lockConnection = postgres(deps.databaseUrl, { max: 1 });
    try {
      const [lock] = await lockConnection<
        { held: boolean }[]
      >`select pg_try_advisory_lock(4192011) as held`;
      if (!lock?.held) return null;
      const running = runningComputers(await deps.provider.list());
      if (running.length === 0) return { stopped: [] };
      const used = await lastUsedByComputer(
        deps.database,
        running.map((computer) => computer.computer),
      );
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      const stopped: string[] = [];
      for (const computer of running) {
        const since =
          used.get(computer.computer) ??
          (computer.startedAt ? new Date(computer.startedAt) : undefined);
        if (!since || since.getTime() > cutoff) continue;
        try {
          await deps.provider.stop({ key: computer.key });
          stopped.push(computer.computer);
          await audit({
            eventType: "computer.terminated_inactive",
            targetType: "computer",
            targetId: computer.computer,
            initiator: DEPLOYMENT_INITIATOR,
            payload: {
              computer: computer.computer,
              ...(computer.key.kind === "bot"
                ? { bot: computer.key.botId }
                : {}),
              idleSince: since.toISOString(),
              inactiveDays: days,
            },
          });
        } catch (error) {
          console.warn(
            JSON.stringify({
              type: "inactive-computer-stop-failed",
              computer: computer.computer,
              error: String(error),
            }),
          );
        }
      }
      await lockConnection`select pg_advisory_unlock(4192011)`;
      return { stopped };
    } finally {
      await lockConnection.end({ timeout: 5 });
    }
  };

  const offboard = async (userId: string, by: string) => {
    await deps.people?.retireOwned(userId, by).catch((error) =>
      console.error(
        JSON.stringify({
          type: "offboard-retire-failed",
          userId,
          error: String(error),
        }),
      ),
    );
    await terminateMemberComputers(userId, { email: by }).catch((error) =>
      console.error(
        JSON.stringify({
          type: "offboard-computers-failed",
          userId,
          error: String(error),
        }),
      ),
    );
  };

  const connection = postgres(deps.databaseUrl, { max: 1 });
  const onChange = () => {
    void refresh().then(() => pushNetworkPolicies());
  };
  await connection.listen(ENTERPRISE_TOPIC, onChange, onChange).catch((error) =>
    console.error(
      JSON.stringify({
        type: "enterprise-listen-failed",
        error: String(error),
      }),
    ),
  );

  const timers = [
    setInterval(() => void refresh(), 60_000),
    setInterval(() => void pushNetworkPolicies(), 30_000),
    setInterval(() => {
      void terminateInactiveComputers().catch(() => undefined);
      void store
        .purgeActions(
          new Date(
            Date.now() - ACTION_RECORD_RETENTION_DAYS * 24 * 60 * 60 * 1000,
          ),
        )
        .catch(() => undefined);
    }, 60 * 60_000),
  ];
  for (const timer of timers) timer.unref?.();
  void pushNetworkPolicies();

  installed = {
    store,
    deps,
    exporter,
    snapshot: () => snapshot,
    refresh,
    capabilityFor: async (userId, capability) =>
      resolveCapability(
        await store.capabilityRows(),
        await store.member(userId),
        capability,
      ).allowed,
    capabilitiesFor: async (userId) =>
      resolveAllCapabilities(
        await store.capabilityRows(),
        await store.member(userId),
      ),
    terminateMemberComputers,
    terminateInactiveComputers,
    pushNetworkPolicies,
    policyForBot,
    networkMemberFor,
    offboard,
    stop: async () => {
      for (const timer of timers) clearInterval(timer);
      delivery.stop();
      for (const remove of removeTaps) remove();
      setPolicyOverlay(null);
      installed = undefined;
      setControlsRuntime(undefined);
      await Promise.allSettled([connection.end(), exporter?.shutdown()]);
    },
  };
  setControlsRuntime(installed);
  return installed;
}
