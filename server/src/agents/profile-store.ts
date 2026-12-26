import {
  type BotAvatarDesign,
  deriveSeededBotAvatarDesign,
  parseStoredBotAvatarDesign,
  randomBotAvatarDesign,
} from "@openbot/shared/avatars";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { capabilityRefusal } from "../admin/capabilities";
import type { Database } from "../db/client";
import {
  agentPreferences,
  agentProfiles,
  agents,
  deploymentPackages,
} from "../db/schema";
import { teamBotPublications } from "../db/schema/team-bots";
import {
  assignedCondition,
  assignedToActor,
  teamBotAccess,
} from "../team-bots/access";
import {
  applyBotImageSettings,
  botImageConfigurationOf,
  botImageSettingsOf,
} from "./image-settings";
import { mayIsolate } from "./isolation";
import { canManageAgent } from "./profile-policy";
import type {
  AgentActor,
  AgentProfile,
  CreateAgentInput,
} from "./profile-types";
import {
  applyVoiceSettings,
  voiceConfigurationOf,
  voiceSettingsOf,
} from "./voice-settings";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Exec = Pick<Database, "select"> | Pick<Tx, "select">;
type R = Record<string, unknown>;
export type ProfileReadExecutor = Exec;
export type AgentRun = { type: "built_in"; configuration: R };

export type AgentProfileStore = {
  list(actor: AgentActor, hidden?: boolean): Promise<AgentProfile[]>;
  get(actor: AgentActor, id: string): Promise<AgentProfile | null>;
  getWithin(
    ex: Exec,
    actor: AgentActor,
    id: string,
  ): Promise<AgentProfile | null>;
  create(
    actor: AgentActor,
    input: CreateAgentInput & { systemPrompt?: string },
  ): Promise<AgentProfile>;
  update(
    actor: AgentActor,
    id: string,
    input: CreateAgentInput,
  ): Promise<AgentProfile>;
  updateAvatarDesign(
    actor: AgentActor,
    id: string,
    d: BotAvatarDesign | null,
    o?: { onlyIfUnset?: boolean },
  ): Promise<AgentProfile>;
  duplicate(actor: AgentActor, id: string): Promise<AgentProfile>;
  setHidden(actor: AgentActor, id: string, hidden: boolean): Promise<void>;
  setPinned(actor: AgentActor, id: string, pinned: boolean): Promise<void>;
  softDelete(actor: AgentActor, id: string): Promise<void>;
};

export class AgentNotFoundError extends Error {
  override name = "AgentNotFoundError";
  constructor(id: string) {
    super(`Agent ${id} was not found.`);
  }
}
export class AgentNotManageableError extends Error {
  override name = "AgentNotManageableError";
  constructor(id: string) {
    super(`Agent ${id} cannot be managed by this actor.`);
  }
}
export class ProtectedAgentError extends Error {
  override name = "ProtectedAgentError";
  constructor(id: string) {
    super(`Agent ${id} is protected.`);
  }
}
export class AgentAssignedError extends Error {
  override name = "AgentAssignedError";
  constructor(_id: string) {
    super("This Bot was assigned to you by an admin and can't be hidden.");
  }
}
export class IsolationRefusedError extends Error {
  override name = "IsolationRefusedError";
  constructor(
    readonly reason: "capability" | "unowned",
    o: { forOwner?: boolean } = {},
  ) {
    const m =
      reason === "unowned"
        ? "This Bot doesn't belong to a person, so it can't have a computer of its own."
        : o.forOwner
          ? "An admin has turned off \"Isolated Bots\" for this Bot's owner, so it can't have a computer of its own."
          : capabilityRefusal("isolatedComputers");
    super(m);
  }
}

const joined = (ex: Exec, a: AgentActor) => {
  const prefOn = and(
    eq(agentPreferences.agentId, agents.id),
    eq(agentPreferences.userId, a.id),
  );
  return ex
    .select({
      id: agents.id,
      name: agents.name,
      title: agentProfiles.title,
      roleDescription: agentProfiles.roleDescription,
      avatarSeed: agentProfiles.avatarSeed,
      avatarDesign: agentProfiles.avatarDesign,
      visibility: agentProfiles.visibility,
      ownerUserId: agentProfiles.ownerUserId,
      packageId: deploymentPackages.id,
      hiddenAt: agentPreferences.hiddenAt,
      pinnedAt: agentPreferences.pinnedAt,
      deletedAt: agentProfiles.deletedAt,
      isolated: agentProfiles.isolated,
      configuration: agents.configuration,
      type: agents.type,
      assignedToMe: sql<boolean>`${assignedToActor(a.id, agents.id)}`,
    })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .leftJoin(agentPreferences, prefOn)
    .leftJoin(deploymentPackages, eq(deploymentPackages.id, agents.packageId));
};

const canSee = (a: AgentActor) =>
  a.role === "admin"
    ? undefined
    : or(
        eq(agentProfiles.visibility, "public"),
        eq(agentProfiles.ownerUserId, a.id),
        teamBotAccess(a.id, agentProfiles.agentId),
      );

const promptOf = (c: unknown) => {
  const p = c && typeof c === "object" ? (c as R).systemPrompt : null;
  return typeof p === "string" && p.trim() ? p.trim() : null;
};

export const runForDuplicate = (src: {
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: unknown;
}): AgentRun | null => {
  const systemPrompt = promptOf(src.configuration);
  return src.type === "built_in" && systemPrompt
    ? { type: "built_in", configuration: { systemPrompt } }
    : null;
};

type Row = Awaited<ReturnType<ReturnType<typeof joined>["execute"]>>[number];
const toProfile = (r: Row): AgentProfile => {
  const st =
    (r.configuration as { personalStarter?: unknown } | null)
      ?.personalStarter === true;
  return {
    id: r.id,
    name: r.name,
    title: r.title,
    roleDescription: r.roleDescription,
    avatarSeed: r.avatarSeed,
    avatarDesign: parseStoredBotAvatarDesign(r.avatarDesign),
    visibility: r.visibility,
    ownerUserId: r.ownerUserId,
    systemOwned: r.packageId !== null && !st,
    hidden: r.hiddenAt !== null,
    pinned: r.pinnedAt !== null,
    assignedToMe: Boolean(r.assignedToMe),
    deletedAt: r.deletedAt,
    isolated: r.isolated,
    instructions: st ? promptOf(r.configuration) : null,
    ...voiceSettingsOf(r.configuration),
    ...botImageSettingsOf(r.configuration),
  };
};

const findOne = async (ex: Exec, a: AgentActor, id: string) => {
  const cond = and(
    eq(agents.id, id),
    isNull(agentProfiles.deletedAt),
    canSee(a),
  );
  const [row] = await joined(ex, a).where(cond);
  return row ? toProfile(row) : null;
};
const mustFind = async (ex: Exec, a: AgentActor, id: string) => {
  const p = await findOne(ex, a, id);
  if (!p) throw new AgentNotFoundError(id);
  return p;
};
const lockAndLoad = async (tx: Tx, a: AgentActor, id: string) => {
  const q1 = tx.select({ id: agents.id }).from(agents);
  await q1.where(eq(agents.id, id)).for("update");
  const q2 = tx.select({ id: agentProfiles.agentId }).from(agentProfiles);
  await q2.where(eq(agentProfiles.agentId, id)).for("update");
  return mustFind(tx, a, id);
};
const checkManage = (a: AgentActor, p: AgentProfile) => {
  if (p.systemOwned) throw new ProtectedAgentError(p.id);
  if (!canManageAgent(a, p)) throw new AgentNotManageableError(p.id);
};
const pickAvatar = async (ex: Exec): Promise<BotAvatarDesign> => {
  const q = ex.select({
    s: agentProfiles.avatarSeed,
    d: agentProfiles.avatarDesign,
  });
  const rows = await q
    .from(agentProfiles)
    .where(isNull(agentProfiles.deletedAt));
  const exclude = rows.map(
    (r) => parseStoredBotAvatarDesign(r.d) ?? deriveSeededBotAvatarDesign(r.s),
  );
  return randomBotAvatarDesign({ preferNonPill: true, exclude });
};
const upsertPref = (
  db: Database,
  a: AgentActor,
  id: string,
  key: "hiddenAt" | "pinnedAt",
  on: boolean,
  chk = false,
) =>
  db.transaction(async (tx) => {
    await mustFind(tx, a, id);
    if (chk && on) {
      const cond = and(
        eq(teamBotPublications.agentId, id),
        sql`${assignedCondition(a.id)}`,
      );
      const q = tx
        .select({ id: teamBotPublications.agentId })
        .from(teamBotPublications);
      const [row] = await q.where(cond).limit(1);
      if (row) throw new AgentAssignedError(id);
    }
    const patch = { [key]: on ? new Date() : null };
    const tgt = [agentPreferences.userId, agentPreferences.agentId];
    const ins = tx
      .insert(agentPreferences)
      .values({ userId: a.id, agentId: id, ...patch });
    await ins.onConflictDoUpdate({ target: tgt, set: patch });
  });

const RC = { isolationLevel: "read committed" as const };

export function createAgentProfileStore(database: Database): AgentProfileStore {
  return {
    async list(actor, hidden = false) {
      const hid = hidden
        ? isNotNull(agentPreferences.hiddenAt)
        : isNull(agentPreferences.hiddenAt);
      const cond = and(isNull(agentProfiles.deletedAt), canSee(actor), hid);
      return (await joined(database, actor).where(cond)).map(toProfile);
    },
    get: (actor, id) => findOne(database, actor, id),
    async getWithin(ex, actor, id) {
      const q = ex.select({ id: agentProfiles.agentId }).from(agentProfiles);
      await q.where(eq(agentProfiles.agentId, id)).for("share");
      return findOne(ex, actor, id);
    },
    async create(actor, input) {
      if (input.isolated === true && !(await mayIsolate(actor.id)))
        throw new IsolationRefusedError("capability");
      return database.transaction(async (tx) => {
        const id = `agent_${crypto.randomUUID()}`;
        const avatarDesign =
          input.avatarDesign === undefined
            ? await pickAvatar(tx)
            : input.avatarDesign;
        const sysPrompt = (input.systemPrompt ?? input.roleDescription).trim();
        await tx.insert(agents).values({
          id,
          name: input.name,
          type: "built_in",
          configuration: {
            systemPrompt: sysPrompt,
            ...voiceConfigurationOf(input),
            ...botImageConfigurationOf(input),
          },
        });
        await tx.insert(agentProfiles).values({
          agentId: id,
          ownerUserId: actor.id,
          title: input.title,
          roleDescription: input.roleDescription,
          avatarSeed: id,
          avatarDesign,
          visibility: input.visibility,
          isolated: input.isolated === true,
        });
        return mustFind(tx, actor, id);
      });
    },
    async update(actor, id, input) {
      if (input.isolated === true) {
        const q = database
          .select({ owner: agentProfiles.ownerUserId })
          .from(agentProfiles);
        const [r] = await q.where(eq(agentProfiles.agentId, id)).limit(1);
        if (r?.owner && !(await mayIsolate(r.owner)))
          throw new IsolationRefusedError("capability", {
            forOwner: r.owner !== actor.id,
          });
      }
      return database.transaction(async (tx) => {
        const p = await lockAndLoad(tx, actor, id);
        if (
          input.isolated === true &&
          (p.systemOwned || p.ownerUserId === null)
        )
          throw new IsolationRefusedError("unowned");
        checkManage(actor, p);
        const updatedAt = new Date();
        const q = tx
          .select({ cfg: agents.configuration, type: agents.type })
          .from(agents);
        const [r] = await q.where(eq(agents.id, id)).limit(1);
        const cfg: R = { ...((r?.cfg ?? {}) as R) };
        const st = cfg.personalStarter === true;
        if (
          !st &&
          r?.type === "built_in" &&
          input.roleDescription !== p.roleDescription
        )
          cfg.systemPrompt = input.roleDescription;
        if (
          st &&
          r &&
          input.instructions !== undefined &&
          input.instructions !== p.instructions
        )
          cfg.systemPrompt = input.instructions;
        applyVoiceSettings(cfg, input);
        applyBotImageSettings(cfg, input);
        const aPatch = { name: input.name, configuration: cfg, updatedAt };
        await tx.update(agents).set(aPatch).where(eq(agents.id, id));
        const pPatch = {
          title: input.title,
          roleDescription: input.roleDescription,
          visibility: input.visibility,
          ...(input.isolated === undefined ? {} : { isolated: input.isolated }),
          ...(input.avatarDesign === undefined
            ? {}
            : { avatarDesign: input.avatarDesign }),
          updatedAt,
        };
        await tx
          .update(agentProfiles)
          .set(pPatch)
          .where(eq(agentProfiles.agentId, id));
        return mustFind(tx, actor, id);
      }, RC);
    },
    updateAvatarDesign: (actor, id, avatarDesign, opts) =>
      database.transaction(async (tx) => {
        checkManage(actor, await lockAndLoad(tx, actor, id));
        const w = opts?.onlyIfUnset
          ? and(
              eq(agentProfiles.agentId, id),
              isNull(agentProfiles.avatarDesign),
            )
          : eq(agentProfiles.agentId, id);
        const patch = { avatarDesign, updatedAt: new Date() };
        await tx.update(agentProfiles).set(patch).where(w);
        return mustFind(tx, actor, id);
      }, RC),
    async duplicate(actor, id) {
      const mayKeep = await mayIsolate(actor.id);
      return database.transaction(async (tx) => {
        const src = await mustFind(tx, actor, id);
        const q = tx
          .select({ type: agents.type, configuration: agents.configuration })
          .from(agents);
        const [stored] = await q.where(eq(agents.id, id)).limit(1);
        const run = stored ? runForDuplicate(stored) : null;
        if (!run) throw new AgentNotFoundError(id);
        const dupId = `agent_${crypto.randomUUID()}`;
        const aRow = {
          id: dupId,
          name: src.name,
          type: run.type,
          configuration: run.configuration,
        };
        await tx.insert(agents).values(aRow);
        await tx.insert(agentProfiles).values({
          agentId: dupId,
          ownerUserId: actor.id,
          title: src.title,
          roleDescription: src.roleDescription,
          avatarSeed: dupId,
          avatarDesign:
            src.avatarDesign ?? deriveSeededBotAvatarDesign(src.avatarSeed),
          visibility: "private",
          isolated: src.isolated && mayKeep,
        });
        return mustFind(tx, actor, dupId);
      });
    },
    setHidden: (actor, id, hidden) =>
      upsertPref(database, actor, id, "hiddenAt", hidden, true),
    setPinned: (actor, id, pinned) =>
      upsertPref(database, actor, id, "pinnedAt", pinned),
    softDelete: (actor, id) =>
      database.transaction(async (tx) => {
        checkManage(actor, await lockAndLoad(tx, actor, id));
        const deletedAt = new Date();
        const patch = { deletedAt, updatedAt: deletedAt };
        await tx
          .update(agentProfiles)
          .set(patch)
          .where(eq(agentProfiles.agentId, id));
      }, RC),
  };
}
