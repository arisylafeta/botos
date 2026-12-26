import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Bp from "@openbot/shared/bot-prompt";
import { REQUEST_APP_CONNECT_TOOL } from "@openbot/shared/connect-prompt";
import {
  defaultModelFor,
  requiresResponsesApi,
} from "@openbot/shared/model-providers";
import { MODEL_TOOL_LIMIT } from "@openbot/shared/model-tool-limit";
import { getPiKeyProviderEntry } from "@openbot/shared/provider-registry";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { ACTION_CARD_PROMPT_GUIDANCE } from "../action-cards/tools";
import {
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import * as Att from "../channels/attachment-parts";
import { currentEdition } from "../edition";
import { START_BOT_GOAL_GUIDANCE } from "../runtime/goal-tool";
import type { AgUiMessage } from "../runtime/pi-agent";
import {
  defaultPiModelFor,
  normalizePiProvider,
  type PiProviderId,
  parseProviderAndModel,
} from "../runtime/provider-auth";
import { SUBAGENT_DELEGATION_GUIDANCE } from "../runtime/subagent-tool";
import { TODO_LIST_GUIDANCE } from "../runtime/todo-tool";
import { inlineToolImages } from "../tool-images";
import { UNTRUSTED_GUIDANCE } from "../untrusted-content";
import { type PlanModelConfig, planModelForEnvironment } from "./plan-model";
import { runModeOf } from "./run-mode";
import { fitToolLimit } from "./tool-search";

export type ToolLimit = { provider: string; limit: number };
export type RegisteredBuiltInAgent = {
  id: string;
  name: string;
  type: "built_in";
  systemPrompt: string;
  title?: string;
  framework?: string;
};
export type RegisteredUnavailableAgent = {
  id: string;
  name: string;
  type: "unavailable";
  reason: string;
};
export type RegisteredAgent =
  | RegisteredBuiltInAgent
  | RegisteredUnavailableAgent;
export type RuntimeModel = {
  provider: PiProviderId;
  defaultModel: string;
  plan?: PlanModelConfig;
  effort?: string;
  listed?: boolean;
  label?: string;
  pinned?: boolean;
};
export type LoadAttachment = (
  id: string,
  threadId: string,
) => Promise<Att.StoredAttachment | null>;
export type MarkAttachmentsSent = (
  ids: readonly string[],
  threadId: string,
) => Promise<void>;
export const OPENBOT_TOOL_LIMIT = "Supabots";

export function toolLimitFor(
  model: { provider: PiProviderId; defaultModel: string },
  _apiKey?: string,
): ToolLimit | null {
  if (model.provider !== "openai") return null;
  const api = process.env.COPILOTKIT_OPENAI_API?.trim().toLowerCase();
  const baseUrl = process.env.OPENAI_BASE_URL?.trim();
  const usesChat = api === "chat" || (Boolean(baseUrl) && api !== "responses");
  return usesChat ? { provider: "OpenAI", limit: MODEL_TOOL_LIMIT } : null;
}

export function toolLimitRefusal(
  botName: string,
  count: number,
  limit: ToolLimit,
): string {
  const whose =
    limit.provider === OPENBOT_TOOL_LIMIT
      ? `Supabots sends at most ${limit.limit} at once`
      : `its model takes at most ${limit.limit} at once`;
  return `${botName} can't answer. It needs ${count} tools on every step, and ${whose}. Ask an admin to check this Bot's setup.`;
}

export function toolLimitRecorder(store: AuditStore) {
  return (actorId: string, initiator?: AuditInitiator) =>
    (
      botId: string,
      refused: { tools: number; limit: number; provider: string },
    ) =>
      recordAuditEvent(store, {
        eventType: "agent.tool_limit_refused",
        targetType: "agent",
        targetId: botId,
        actorUserId: actorId,
        ...(initiator ? { initiator } : {}),
        payload: { bot: botId, ...refused },
      });
}

const expandApp = (raw: string) => {
  const t = raw.trim();
  if (!t) return "";
  const s = t.replace(/^(?:composio|arcade)-/i, "");
  return s && s !== t ? `${t} ${s}` : t;
};

const addStr = (out: string[], v: unknown, exp = false) => {
  if (typeof v === "string" && v.trim())
    out.push(exp ? expandApp(v) : v.trim());
};

export function extractToolBudgetQuery(
  messages: readonly AgUiMessage[],
): string {
  const parts: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") addStr(parts, m.content);
    else if (Array.isArray(m.content)) {
      const txt = m.content
        .flatMap((c) =>
          c &&
          typeof c === "object" &&
          "type" in c &&
          c.type === "text" &&
          "text" in c &&
          typeof c.text === "string"
            ? [c.text.trim()]
            : [],
        )
        .filter(Boolean)
        .join(" ");
      if (txt) parts.push(txt);
    }
    break;
  }
  for (let i = Math.max(0, messages.length - 8); i < messages.length; i += 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === "assistant" && "toolCalls" in m && m.toolCalls) {
      for (const call of m.toolCalls) {
        if (call.function?.name !== REQUEST_APP_CONNECT_TOOL) continue;
        try {
          const p = JSON.parse(call.function.arguments || "{}") as Record<
            string,
            unknown
          >;
          addStr(parts, p.app, true);
          addStr(parts, p.reason);
        } catch {}
      }
    } else if (m.role === "tool" && typeof m.content === "string") {
      try {
        const p = JSON.parse(m.content) as Record<string, unknown>;
        if (p.status === "connected") {
          addStr(parts, p.app, true);
          addStr(parts, p.serverId, true);
        }
      } catch {}
    }
  }
  return parts.filter(Boolean).join(" ");
}

export function fitTurnTools(input: {
  tools: readonly GrantedTool[];
  inputTools?: readonly { name: string }[];
  messages?: readonly AgUiMessage[];
  limit?: number;
  pinned?: ReadonlySet<string>;
}) {
  const limit = Math.max(0, input.limit ?? MODEL_TOOL_LIMIT);
  const sNames = new Set(input.tools.map((t) => t.name));
  const extra = new Set(
    (input.inputTools ?? []).map((t) => t.name).filter((n) => !sNames.has(n)),
  );
  const kept = fitToolLimit(input.tools, {
    limit: Math.max(0, limit - extra.size),
    text: extractToolBudgetQuery(input.messages ?? []),
    pinned: input.pinned,
  });
  const keptNames = new Set(kept.map((t) => t.name));
  const later = new Set(
    input.tools.filter((t) => !keptNames.has(t.name)).map((t) => t.name),
  );
  return { kept, later, totalToolCount: kept.length + extra.size, limit };
}

function stripQualifier(provider: PiProviderId, modelId: string): string {
  const pfx = `${provider}/`;
  if (!modelId.startsWith(pfx)) return modelId;
  const rest = modelId.slice(pfx.length);
  return !rest || (provider === "openrouter" && !rest.includes("/"))
    ? modelId
    : rest;
}

export function resolveModelForRun(
  base: RuntimeModel,
  ov: {
    model: string;
    provider?: PiProviderId;
    effort?: string;
    label?: string;
  },
  env: Record<string, string | undefined> = process.env,
): RuntimeModel {
  const trimmed = ov.model.trim();
  const tail = {
    ...(ov.effort ? { effort: ov.effort } : {}),
    ...(ov.label ? { label: ov.label } : {}),
  };
  if (ov.provider) {
    const def = stripQualifier(ov.provider, trimmed) || trimmed;
    const dropPlan = ov.provider !== base.provider ? { plan: undefined } : {};
    return {
      ...base,
      provider: ov.provider,
      defaultModel: def,
      ...dropPlan,
      ...tail,
    };
  }
  const parsed = parseProviderAndModel(trimmed);
  const customOai =
    base.provider === "openai" && Boolean(env.OPENAI_BASE_URL?.trim());
  const slashIds = getPiKeyProviderEntry(base.provider)?.slashModelIds === true;
  const ok =
    parsed.provider &&
    parsed.modelId &&
    !(slashIds && parsed.provider !== base.provider) &&
    !(customOai && parsed.provider !== "openai");
  if (ok && parsed.provider && parsed.modelId) {
    const dropPlan =
      parsed.provider !== base.provider ? { plan: undefined } : {};
    return {
      ...base,
      provider: parsed.provider,
      defaultModel: parsed.modelId,
      ...dropPlan,
      ...tail,
    };
  }
  return { ...base, defaultModel: trimmed, ...tail };
}

export function normalizeModelBaseUrls(
  env: Record<string, string | undefined> = process.env,
): void {
  for (const key of ["OPENAI_BASE_URL", "ANTHROPIC_BASE_URL"]) {
    const val = env[key]?.trim();
    if (!val) delete env[key];
    else if (key === "ANTHROPIC_BASE_URL") {
      const b = val.replace(/\/+$/, "");
      env[key] = /\/v\d+$/.test(b) ? b : `${b}/v1`;
    } else env[key] = val;
  }
}

export function runtimeModelForEnvironment(
  pkg: RuntimeModel,
  env: Record<string, string | undefined> = process.env,
): RuntimeModel {
  const selModel = (env.SUPABOTS_MODEL ?? env.BOT_MODEL)?.trim();
  const selProv = (env.SUPABOTS_PROVIDER ?? env.BOT_PROVIDER)?.trim();
  const oauthAnt =
    env.CLAUDE_CODE_OAUTH_TOKEN?.trim() && !env.OPENAI_API_KEY?.trim();
  const provider: PiProviderId =
    (selProv ? normalizePiProvider(selProv) : undefined) ??
    (selProv === "" ? "openai" : oauthAnt ? "anthropic" : pkg.provider);
  const defaultModel =
    provider === pkg.provider
      ? pkg.defaultModel
      : provider === "anthropic"
        ? defaultModelFor("anthropic")
        : provider === "openai"
          ? "gpt-5.6-terra"
          : defaultPiModelFor(provider);
  const plan = planModelForEnvironment(env);
  return selModel
    ? { provider, plan, defaultModel: selModel, pinned: true }
    : { provider, plan, defaultModel };
}

export function chooseOpenAIApi(
  model: RuntimeModel,
  env: Record<string, string | undefined> = process.env,
): "responses" | undefined {
  if (
    model.provider !== "openai" ||
    env.COPILOTKIT_OPENAI_API?.trim() ||
    !env.OPENAI_BASE_URL?.trim() ||
    !requiresResponsesApi(model.defaultModel)
  )
    return undefined;
  env.COPILOTKIT_OPENAI_API = "responses";
  return "responses";
}

export const selfAddressGuidance = (name: string) => {
  const named = /\bbot$/i.test(name.trim()) ? `the ${name}` : `the ${name} Bot`;
  return `People call you "${name}" or "${named}". A request to ask, message or hand work to ${name} is a request to you, so answer it yourself.`;
};

export function registeredAgentFromRow(row: {
  id: string;
  name: string;
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: unknown;
  title: string;
  roleDescription: string;
}): RegisteredAgent | null {
  const cfg = row.configuration;
  if (
    !cfg ||
    typeof cfg !== "object" ||
    Array.isArray(cfg) ||
    row.type !== "built_in"
  )
    return null;
  const sp = (cfg as Record<string, unknown>).systemPrompt;
  const trimmed = typeof sp === "string" ? sp.trim() : "";
  if (!trimmed) return null;
  const title = row.title.trim();
  return {
    id: row.id,
    name: row.name,
    type: "built_in",
    systemPrompt: trimmed,
    ...(title ? { title } : {}),
    framework: "Supabots",
  };
}

export async function inlineMessageAttachments(
  messages: AgUiMessage[],
  threadId: string,
  loadAttachment?: LoadAttachment,
  markAttachmentsSent?: MarkAttachmentsSent,
): Promise<AgUiMessage[]> {
  let next = messages;
  if (loadAttachment) {
    const asked = messages.reduce(
      (last, m, i) => (m.role === "user" ? i : last),
      -1,
    );
    const budget = Att.newInlineBudget();
    const inlined = [...messages];
    let sentIds: readonly string[] = [];
    let changed = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== "user") continue;
      const mode = i === asked ? "fail" : "note";
      const content = await Att.resolveAttachmentParts(
        m.content,
        (id) => loadAttachment(id, threadId),
        mode,
        budget,
      );
      if (i === asked) sentIds = Att.attachmentIdsIn(m.content);
      if (content !== m.content) {
        inlined[i] = { ...m, content: content as typeof m.content };
        changed = true;
      }
    }
    if (markAttachmentsSent && sentIds.length > 0)
      await markAttachmentsSent(sentIds, threadId);
    if (changed) next = inlined;
  }
  return inlineToolImages(next);
}

const ARTIFACT_DESIGN_GUIDANCE = (() => {
  const sp = join(
    import.meta.dir,
    "../../../skills/artifacts/artifact-design/SKILL.md",
  );
  if (existsSync(sp))
    return readFileSync(sp, "utf8")
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "")
      .trim();
  return readFileSync(
    join(import.meta.dir, "../artifacts/artifact-design.md"),
    "utf8",
  ).trim();
})();

export function buildTurnSystemPrompt(
  agent: RegisteredBuiltInAgent,
  runModel: RuntimeModel,
  computerGuidance?: Bp.ComputerGuidance,
  standing?: string | null,
  timeZone?: string,
  initiator?: AuditInitiator,
  o?: {
    hasSearch?: boolean;
    toolGuidance?: string;
    canRequestAppConnect?: boolean;
    hasDiscover?: boolean;
    hasArtifactTools?: boolean;
    hasActionCardTools?: boolean;
    hasSubagentTool?: boolean;
    hasTodoTool?: boolean;
    hasGoalTool?: boolean;
    backgroundAgentsGuidance?: string | null;
  },
): string {
  const personal = currentEdition() === "personal";
  const sub = agent.title?.trim();
  const modelName = runModel.label ?? runModel.defaultModel;
  const idLine = [
    `You are ${agent.name}, a Bot in Supabots.`,
    ...(sub ? [/[.!?]$/.test(sub) ? sub : `${sub}.`] : []),
    selfAddressGuidance(agent.name),
    ...(agent.framework ? [Bp.frameworkGuidance(agent.framework)] : []),
  ].join(" ");
  const comp = computerGuidance
    ? [
        computerGuidance({
          search: o?.hasSearch ?? true,
          personal,
          canRequestAppConnect: o?.canRequestAppConnect === true,
        }),
      ]
    : [];
  const conn = o?.canRequestAppConnect
    ? Bp.promptSection(
        "app_connections",
        Bp.appConnectionsGuidance({
          personal,
          hasDiscover: o.hasDiscover !== false,
        }),
      )
    : [];
  const sections = [
    idLine,
    agent.systemPrompt,
    Bp.ROLE_SCOPE_GUIDANCE,
    ...Bp.workingGuidance({ untrusted: UNTRUSTED_GUIDANCE, model: modelName }),
    ...comp,
    ...(o?.hasArtifactTools
      ? Bp.promptSection("artifact_design", ARTIFACT_DESIGN_GUIDANCE)
      : []),
    ...(o?.hasActionCardTools
      ? Bp.promptSection("action_board", ACTION_CARD_PROMPT_GUIDANCE)
      : []),
    ...(o?.hasSubagentTool
      ? Bp.promptSection("subagent_delegation", SUBAGENT_DELEGATION_GUIDANCE)
      : []),
    ...(o?.hasTodoTool
      ? Bp.promptSection("bot_todos", TODO_LIST_GUIDANCE)
      : []),
    ...(o?.hasGoalTool
      ? Bp.promptSection("bot_goal_crafting", START_BOT_GOAL_GUIDANCE)
      : []),
    ...Bp.promptSection("background_agents", o?.backgroundAgentsGuidance),
    ...Bp.promptSection("apps", o?.toolGuidance),
    ...conn,
    ...(standing?.trim() ? [standing.trim()] : []),
    Bp.runModeGuidance(runModeOf(initiator)),
    Bp.modelGuidance(modelName),
    Bp.todayGuidance(new Date(), timeZone),
  ];
  return sections.filter(Boolean).join("\n\n");
}
