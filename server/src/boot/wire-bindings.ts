import type { GoalSnapshot } from "@openbot/shared/bot-dock";
import type {
  AgUiAbstractAgent as AbstractAgent,
  TurnRunner,
} from "@openbot/toolkit/turn";
import type { AgentActor } from "../agents/profile-types";
import type { ApprovalRecord } from "../approvals/types";
import type { AuditInitiator } from "../audit";
import type { createBackgroundAgentRuntime } from "../background-agents";
import type { ModelChoices } from "../channels/model-choice";
import type { toThreadMessages } from "../chat/pause-tools";
import type { ChatRunnerDeps } from "../chat/runner";
import type { DeliveryScope } from "../delivery/types";
import type { PluginStore } from "../plugins/store";
import type { createRequestActor } from "../request-actor";
import type { ResponsibilityEngine } from "../responsibilities/engine";
import type {
  PiProviderId,
  ResolveWebOAuthTokenFn,
} from "../runtime/provider-auth";

type BackgroundAgentRuntime = ReturnType<typeof createBackgroundAgentRuntime>;

/**
 * Typed late-bound hooks connecting acyclic boot wiring phases without
 * temporal-dead-zone closures or cross-module circular imports.
 */
export interface BootBindings {
  personSpoke?: (ownerUserId: string, channelId: string) => void;
  retirePluginConnections: PluginStore["retireConnectionsFor"];
  signOutRecorders: (userId: string, ending: string) => Promise<void>;
  resolveRecorder: Parameters<typeof createRequestActor>[0]["resolveRecorder"];
  readChatThreadMessages: (params: {
    threadId: string;
    userId: string;
  }) => Promise<ReturnType<typeof toThreadMessages>>;
  deliveryNotifications: (
    scope: DeliveryScope,
    input: {
      id: string;
      text: string;
      kind: "reply" | "question" | "approval";
      requestId?: string;
    },
  ) => Promise<void>;
  publishGoalUpdated: (
    userId: string,
    botId: string,
    goal: GoalSnapshot,
  ) => void;
  resolveGoalJudgeThreadId: (
    userId: string,
    botId: string,
  ) => string | undefined;
  pickModelForRun: ModelChoices["forRun"];
  resolveProviderApiKey: (provider: PiProviderId) => Promise<string | null>;
  resolveWebOAuthToken: ResolveWebOAuthTokenFn;
  syncActionCardApprovalSettled: (event: {
    ownerUserId: string;
    approvalId: string;
    status: ApprovalRecord["status"];
  }) => void;
  runApprovalContinuation: TurnRunner;
  ingestResponsibilityEvent: ResponsibilityEngine["ingest"];
  listReachableBackgroundAgents: BackgroundAgentRuntime["listReachableAgentsForBot"];
  resolveAgentForActor: (
    actor: AgentActor,
    agentId: string,
    options?: {
      initiator?: AuditInitiator;
      depth?: number;
      subagent?: boolean;
      groupId?: string;
      modelOverride?: string;
      effortOverride?: string;
    },
  ) => Promise<AbstractAgent>;
  proactiveAllowed: (ownerUserId: string) => Promise<boolean>;
  getChatRunnerDeps: () => ChatRunnerDeps;
}

function uninitialized(name: string): never {
  throw new Error(`Boot binding "${name}" was called before initialization.`);
}

export function createBootBindings(): BootBindings {
  return {
    retirePluginConnections: async () =>
      uninitialized("retirePluginConnections"),
    signOutRecorders: async () => uninitialized("signOutRecorders"),
    resolveRecorder: async () => null,
    readChatThreadMessages: async () => uninitialized("readChatThreadMessages"),
    deliveryNotifications: async () => uninitialized("deliveryNotifications"),
    publishGoalUpdated: () => {},
    resolveGoalJudgeThreadId: () => undefined,
    pickModelForRun: async () => uninitialized("pickModelForRun"),
    resolveProviderApiKey: async () => null,
    resolveWebOAuthToken: async () => null,
    syncActionCardApprovalSettled: () => {},
    runApprovalContinuation: async () =>
      uninitialized("runApprovalContinuation"),
    ingestResponsibilityEvent: async () =>
      uninitialized("ingestResponsibilityEvent"),
    listReachableBackgroundAgents: async () => [],
    resolveAgentForActor: async () => uninitialized("resolveAgentForActor"),
    proactiveAllowed: async () => false,
    getChatRunnerDeps: () => uninitialized("getChatRunnerDeps"),
  };
}
