import type { ComputerGuidance } from "@openbot/shared/bot-prompt";
import { getPiKeyProviderEntry } from "@openbot/shared/provider-registry";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { AuditInitiator } from "../audit";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
} from "../db/schema";
import type { LoadPersonalMemory } from "../memory/tools";
import type { SelectableSkill, Selection } from "../plugins/selection";
import type { BotApp } from "../plugins/tools";
import * as Pi from "../runtime/pi-agent";
import type {
  PiProviderId,
  ResolveWebOAuthTokenFn,
} from "../runtime/provider-auth";
import type { ToolLoadout } from "../runtime/tool-loadout";
import { teamBotAccess } from "../team-bots/access";
import type { AgentActor } from "./profile-types";
import type { RefusingProvider } from "./provider-refusal";
import {
  type LoadAttachment,
  type MarkAttachmentsSent,
  type RegisteredAgent,
  type RuntimeModel,
  registeredAgentFromRow,
} from "./tool-limit";

type AgIn = Pi.AgUiRunInput;
type RTool = Pi.PiRuntimeTool;

export type IdentifyUser = (
  req: Request,
) => Promise<{ id: string; name: string }>;
export type IdentifyActor = (req: Request) => Promise<AgentActor>;
export type AgentStandingProfile = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
};
export type AgentRunChoice = {
  model: string;
  provider?: PiProviderId;
  label?: string;
  effort?: string;
  listed?: boolean;
};
export type ToolSelection = {
  loadSkills: (botId: string) => Promise<SelectableSkill[]>;
  choose: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  record?: (botId: string, selection: Selection<GrantedTool>) => Promise<void>;
  floor?: number;
};
export type LoadAgentsForActor = (
  actor: AgentActor,
) => Promise<RegisteredAgent[]>;
export type LoadToolsForBot = (
  botId: string,
  input?: AgIn,
) => Promise<GrantedTool[]>;
export type LoadAppsForBot = (botId: string) => Promise<readonly BotApp[]>;
export type LoadInstructions = (botId?: string) => Promise<string | null>;
export type SignRun = (
  botId: string,
  runId: string,
  threadId: string,
  prev?: unknown,
) => string;
export type HandoffForRun = (
  botId: string,
  input: AgIn,
) => Promise<GrantedTool[]>;
export type TurnToolsForRun = (
  botId: string,
  input: AgIn,
) => Promise<GrantedTool[]>;
export type TodoToolForBot = (botId: string) => RTool | null;
export type GoalToolForBot = (botId: string) => RTool | null;
export type BackgroundAgentToolsForRun = (
  botId: string,
  input: AgIn,
) => Promise<{ tools: GrantedTool[]; promptSection: string | null }>;
export type AsksEveryStepForRun = (input: AgIn) => Promise<boolean>;
export type OnSubagentApprovalSuspended = (
  s: HeadlessToolSuspension,
  meta?: { toolCallId: string },
) => void | Promise<void>;
export type HoldsTools = (input: AgIn) => boolean;
export type PickedModel = (input: AgIn) => Promise<AgentRunChoice | null>;
export type ResolveProviderApiKey = (
  provider: PiProviderId,
) => Promise<string | null>;
export type RecordToolLimitRefusal = (
  botId: string,
  r: { tools: number; limit: number; provider: string },
) => Promise<void>;

export type TurnConfig = {
  registered: readonly RegisteredAgent[];
  model: RuntimeModel;
  apiKey: string | null;
  loadTools?: LoadToolsForBot;
  computerGuidance?: ComputerGuidance;
  loadVendors?: () => Promise<readonly string[]>;
  handoff?: HandoffForRun;
  loadInstructions?: LoadInstructions;
  initiator?: AuditInitiator;
  loadAttachment?: LoadAttachment;
  markAttachmentsSent?: MarkAttachmentsSent;
  loadPersonalMemory?: LoadPersonalMemory;
  recordToolLimitRefusal?: RecordToolLimitRefusal;
  holdsTools?: HoldsTools;
  pickedModel?: PickedModel;
  loadApps?: LoadAppsForBot;
  turnTools?: TurnToolsForRun;
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  resolveProviderApiKey?: ResolveProviderApiKey;
  todoToolForBot?: TodoToolForBot;
  asksEveryStepForRun?: AsksEveryStepForRun;
  onSubagentApprovalSuspended?: OnSubagentApprovalSuspended;
  goalToolForBot?: GoalToolForBot;
  backgroundAgentTools?: BackgroundAgentToolsForRun;
  loadout?: ToolLoadout;
};

type TailHead = [
  unknown?,
  LoadToolsForBot?,
  SignRun?,
  ComputerGuidance?,
  (() => Promise<readonly string[]>)?,
  ToolSelection?,
  unknown?,
  HandoffForRun?,
];
type TailMid = [
  LoadInstructions?,
  AuditInitiator?,
  LoadAttachment?,
  MarkAttachmentsSent?,
  unknown?,
  LoadPersonalMemory?,
  RecordToolLimitRefusal?,
  HoldsTools?,
  PickedModel?,
];
type TailEnd = [
  LoadAppsForBot?,
  TurnToolsForRun?,
  ResolveWebOAuthTokenFn?,
  ResolveProviderApiKey?,
  TodoToolForBot?,
  AsksEveryStepForRun?,
  OnSubagentApprovalSuspended?,
  GoalToolForBot?,
  BackgroundAgentToolsForRun?,
];
export type LegacyAgentTail = [
  ...TailHead,
  ...TailMid,
  ReadonlyMap<string, string>?,
  ...TailEnd,
];
export type ResolveAgentTail = [...TailHead, string?, ...TailMid, ...TailEnd];

const LABELS: Partial<Record<PiProviderId, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  "openai-codex": "OpenAI",
  "github-copilot": "GitHub Copilot",
  xai: "xAI",
  ollama: "Ollama",
};
export const refusingProviderFor = (m: RuntimeModel): RefusingProvider => ({
  provider:
    LABELS[m.provider] ??
    getPiKeyProviderEntry(m.provider)?.displayName ??
    "OpenAI",
  signIn: false,
});

export class UnavailableBotAgent extends Pi.PiAgUiAgent {
  constructor(
    private readonly u: Extract<RegisteredAgent, { type: "unavailable" }>,
  ) {
    super({ agentId: u.id });
  }
  override run(): Pi.AgUiRunStream {
    return Pi.createAgUiErrorStream(this.u.reason);
  }
}

export const appendSteerMessages = (input: AgIn, steers: string[]): AgIn =>
  steers.length
    ? {
        ...input,
        messages: [
          ...(input.messages ?? []),
          {
            id: `steer-${crypto.randomUUID()}`,
            role: "user" as const,
            content: steers.join("\n\n"),
          },
        ],
      }
    : input;

export const turnConfigFromTail = (
  registered: readonly RegisteredAgent[],
  model: RuntimeModel,
  apiKey: string | null,
  t: LegacyAgentTail | ResolveAgentTail,
  midShift: 0 | 1,
): TurnConfig => {
  const r = t as readonly unknown[];
  const m = 8 + midShift;
  return {
    registered,
    model,
    apiKey,
    loadTools: r[1] as LoadToolsForBot | undefined,
    computerGuidance: r[3] as ComputerGuidance | undefined,
    loadVendors: r[4] as (() => Promise<readonly string[]>) | undefined,
    handoff: r[7] as HandoffForRun | undefined,
    loadInstructions: r[m] as LoadInstructions | undefined,
    initiator: r[m + 1] as AuditInitiator | undefined,
    loadAttachment: r[m + 2] as LoadAttachment | undefined,
    markAttachmentsSent: r[m + 3] as MarkAttachmentsSent | undefined,
    loadPersonalMemory: r[m + 5] as LoadPersonalMemory | undefined,
    recordToolLimitRefusal: r[m + 6] as RecordToolLimitRefusal | undefined,
    holdsTools: r[m + 7] as HoldsTools | undefined,
    pickedModel: r[m + 8] as PickedModel | undefined,
    loadApps: r[18] as LoadAppsForBot | undefined,
    turnTools: r[19] as TurnToolsForRun | undefined,
    resolveWebOAuthToken: r[20] as ResolveWebOAuthTokenFn | undefined,
    resolveProviderApiKey: r[21] as ResolveProviderApiKey | undefined,
    todoToolForBot: r[22] as TodoToolForBot | undefined,
    asksEveryStepForRun: r[23] as AsksEveryStepForRun | undefined,
    onSubagentApprovalSuspended: r[24] as
      | OnSubagentApprovalSuspended
      | undefined,
    goalToolForBot: r[25] as GoalToolForBot | undefined,
    backgroundAgentTools: r[26] as BackgroundAgentToolsForRun | undefined,
  };
};

export function createRuntimeAgentLoader(database: Database) {
  return async (actor: AgentActor): Promise<RegisteredAgent[]> => {
    const [active, tombstones] = await Promise.all([
      selectActiveAgents(database, actor),
      selectTombstoneAgents(database, actor),
    ]);
    const registered = new Map<string, RegisteredAgent>();
    for (const row of active) {
      const agent = registeredAgentFromRow(row);
      if (agent) registered.set(agent.id, agent);
    }
    for (const row of tombstones) {
      if (registered.has(row.id)) continue;
      registered.set(row.id, {
        id: row.id,
        name: row.name,
        type: "unavailable",
        reason: `${row.name} has been deleted and can no longer run. Its conversations remain readable.`,
      });
    }
    return [...registered.values()];
  };
}

function selectActiveAgents(database: Database, actor: AgentActor) {
  return database
    .select({
      id: agents.id,
      name: agents.name,
      type: agents.type,
      configuration: agents.configuration,
      title: agentProfiles.title,
      roleDescription: agentProfiles.roleDescription,
    })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .where(
      and(
        isNull(agentProfiles.deletedAt),
        actor.role === "admin"
          ? undefined
          : or(
              eq(agentProfiles.visibility, "public"),
              eq(agentProfiles.ownerUserId, actor.id),
              teamBotAccess(actor.id, agentProfiles.agentId),
            ),
      ),
    );
}

function selectTombstoneAgents(database: Database, actor: AgentActor) {
  return database
    .selectDistinct({ id: agents.id, name: agents.name })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .innerJoin(channelAgents, eq(channelAgents.agentId, agents.id))
    .innerJoin(
      channels,
      and(eq(channels.id, channelAgents.channelId), isNull(channels.deletedAt)),
    )
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channelAgents.channelId),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .where(isNotNull(agentProfiles.deletedAt));
}
