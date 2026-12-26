import type { AppVariables } from "../../auth/guards";
import { currentEdition } from "../../edition";
import { ownerGrantRefusal } from "../owner-grants";
import {
  ALWAYS_ON_REFUSAL,
  EVERY_BOT_ASKS_REFUSAL,
  EVERY_BOT_REFUSAL,
  isAlwaysOn,
} from "../personal-defaults";
import {
  asSharedUseApproval,
  exposureOf,
  type SharedUseApproval,
} from "../shared-use";
import type { PluginKind } from "../store";
import type { PluginRouteContext } from "./context";

export async function sharedGrantApproval(
  { store, shared }: Pick<PluginRouteContext, "store" | "shared">,
  ref: string,
  agentId: string,
  sent: unknown,
): Promise<
  { appId: string; approval: SharedUseApproval | null } | "unreadable"
> {
  if (!shared) return { appId: "", approval: null };
  const [serverId] = ref.split("/");
  const appId = await shared.use.appIdOf(serverId ?? "");
  if ((await store.serverAddress(appId))?.accountMode !== "shared") {
    return { appId, approval: null };
  }
  if (sent !== undefined) {
    const approval = asSharedUseApproval(sent);
    return approval ? { appId, approval } : "unreadable";
  }
  if ((await shared.use.approvalSource(agentId, appId)) === "admin") {
    return { appId, approval: null };
  }
  return {
    appId,
    approval: exposureOf(await shared.use.botFacts(agentId)),
  };
}

const GRANT_KINDS = new Set<PluginKind>(["mcp", "skill", "bot"]);

export const asGrantKind = (value: unknown): PluginKind | null =>
  typeof value === "string" && GRANT_KINDS.has(value as PluginKind)
    ? (value as PluginKind)
    : null;

export function createGrantRefusalHelpers({
  store,
  composio,
  skillActor,
}: Pick<PluginRouteContext, "store" | "composio" | "skillActor">) {
  async function ownerMcpRefusal(
    context: { var: AppVariables },
    ref: string,
    agentId: string,
  ): Promise<string | null> {
    const actorId = context.var.actor.id;
    if (
      !(await store.agentIsRegistered(agentId)) ||
      (await store.agentOwner(agentId)) !== actorId
    ) {
      return "Only an admin can choose which Bots use a tool.";
    }
    const [serverId] = ref.split("/");
    const inspected = serverId
      ? await store.inspectApp({
          app: serverId,
          agentId,
          userId: actorId,
          composioConfigured: Boolean(composio),
        })
      : null;
    if (!inspected?.rowIds.includes(serverId ?? "")) {
      return `${serverId} hasn't been added yet. Only an admin can add it.`;
    }
    const refusal = await ownerGrantRefusal(store, actorId, agentId, inspected);
    if (refusal) return refusal;
    if (!(await store.appTools(serverId ?? "")).some((t) => t.ref === ref)) {
      return `${inspected.access.displayName} doesn't have that action.`;
    }
    return null;
  }

  async function enablementRefusal(
    context: { var: AppVariables },
    kind: PluginKind,
    ref: string,
    agentId: string,
    intent: "grant" | "revoke",
  ): Promise<string | null> {
    const actor = skillActor(context);
    if (kind === "mcp") {
      if (!actor.isAdmin) {
        if (intent === "revoke") {
          if (
            typeof store.agentIsRegistered !== "function" ||
            typeof store.agentOwner !== "function" ||
            typeof store.grantAuthority !== "function" ||
            !(await store.agentIsRegistered(agentId)) ||
            (await store.agentOwner(agentId)) !== actor.id
          ) {
            return "Only an admin can choose which Bots use a tool.";
          }
          const authority = await store.grantAuthority("mcp", ref, agentId);
          if (authority === "admin") {
            return "An admin gave this Bot that action, so only an admin can take it off.";
          }
          return null;
        }
        return ownerMcpRefusal(context, ref, agentId);
      }
      if (intent === "revoke") return null;
      const [serverId] = ref.split("/");
      if (!(await store.serverExists(serverId ?? ""))) {
        return `${serverId} hasn't been added yet. Add it first, then give its tools to a Bot.`;
      }
      if (!(await store.agentIsRegistered(agentId))) {
        return "There is no such Bot.";
      }
      return null;
    }
    if (kind === "bot") {
      if (!actor.isAdmin) {
        return "Only an admin can choose which Bots hand work to another Bot.";
      }
      if (intent === "revoke") return null;
      if (ref === agentId) {
        return "A Bot cannot be granted itself to hand work to.";
      }
      if (!(await store.agentIsRegistered(agentId))) {
        return "There is no such Bot.";
      }
      if (!(await store.agentIsRegistered(ref))) {
        return `There is no Bot called ${ref} to hand work to.`;
      }
      return null;
    }
    if (actor.isAdmin) {
      if (intent === "revoke") return null;
      if ((await store.skillOwner(ref)) === undefined) {
        return `There is no skill called ${ref}.`;
      }
      if (!(await store.agentIsRegistered(agentId))) {
        return "There is no such Bot.";
      }
      return null;
    }
    const owner = await store.skillOwner(ref);
    if (owner === undefined) return `There is no skill called ${ref}.`;
    if (owner !== actor.id) {
      return owner === null
        ? `${ref} belongs to everyone. Only an admin can choose which Bots use it.`
        : `${ref} is somebody else's skill.`;
    }
    const botOwner = await store.agentOwner(agentId);
    if (botOwner === undefined) return "There is no such Bot.";
    if (botOwner !== actor.id) {
      return "You can only put your own skills on Bots you own.";
    }
    return null;
  }

  async function revokeRefusal(
    context: { var: AppVariables },
    kind: PluginKind,
    ref: string,
    agentId: string,
  ): Promise<string | null> {
    if (kind === "mcp" && isAlwaysOn(ref)) return ALWAYS_ON_REFUSAL;
    if (kind === "mcp" && currentEdition() === "personal") {
      return EVERY_BOT_REFUSAL;
    }
    if (kind === "bot" && currentEdition() === "personal") {
      return EVERY_BOT_ASKS_REFUSAL;
    }
    return enablementRefusal(context, kind, ref, agentId, "revoke");
  }

  return { enablementRefusal, revokeRefusal };
}
