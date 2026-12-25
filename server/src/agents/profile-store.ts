import {
  type BotAvatarDesign,
  deriveSeededBotAvatarDesign,
  parseStoredBotAvatarDesign,
} from "@openbot/shared/bot-avatar-design";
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

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type DatabaseExecutor = Pick<Database, "select"> | Pick<Transaction, "select">;

/** Something that can read profiles: the pool, or a caller's open transaction. */
export type ProfileReadExecutor = DatabaseExecutor;

export type AgentProfileStore = {
  list(actor: AgentActor, hidden?: boolean): Promise<AgentProfile[]>;
  get(actor: AgentActor, id: string): Promise<AgentProfile | null>;
  /**
   * `get`, but on the caller's own transaction and holding the profile against deletion until that
   * transaction ends.
   *
   * A caller that writes rows referencing an agent has to validate it here rather than through
   * `get`. `get` borrows a second pooled connection, which deadlocks the caller's transaction once
   * every connection is held by one, and reads an unlocked snapshot, so a deletion committing
   * between the check and the insert leaves rows pointing at an agent that no longer runs.
   */
  getWithin(
    executor: ProfileReadExecutor,
    actor: AgentActor,
    id: string,
  ): Promise<AgentProfile | null>;
  create(
    actor: AgentActor,
    input: CreateAgentInput & {
      /**
       * Optional explicit system prompt for the built-in Bot. Defaults to `roleDescription`.
       */
      systemPrompt?: string;
    },
  ): Promise<AgentProfile>;
  update(
    actor: AgentActor,
    id: string,
    input: CreateAgentInput,
  ): Promise<AgentProfile>;
  /**
   * Update only `agent_profiles.avatar_design` without touching name, instructions, or visibility.
   * When `onlyIfUnset` is true, guards the write with `WHERE avatar_design IS NULL` so legacy
   * browser backfills never overwrite a newer design.
   */
  updateAvatarDesign(
    actor: AgentActor,
    id: string,
    avatarDesign: BotAvatarDesign | null,
    options?: { onlyIfUnset?: boolean },
  ): Promise<AgentProfile>;
  duplicate(actor: AgentActor, id: string): Promise<AgentProfile>;
  setHidden(actor: AgentActor, id: string, hidden: boolean): Promise<void>;
  setPinned(actor: AgentActor, id: string, pinned: boolean): Promise<void>;
  softDelete(actor: AgentActor, id: string): Promise<void>;
};

export class AgentNotFoundError extends Error {
  constructor(id: string) {
    super(`Agent ${id} was not found.`);
    this.name = "AgentNotFoundError";
  }
}

export class AgentNotManageableError extends Error {
  constructor(id: string) {
    super(`Agent ${id} cannot be managed by this actor.`);
    this.name = "AgentNotManageableError";
  }
}

export class ProtectedAgentError extends Error {
  constructor(id: string) {
    super(`Agent ${id} is protected.`);
    this.name = "ProtectedAgentError";
  }
}

/**
 * A Bot was asked to have a computer of its own and may not.
 *
 * `capability`: the person asking does not hold "Isolated Bots". `unowned`: the Bot belongs to the
 * deployment rather than a person (a tenant package's Bot, or one whose owner was removed), and the
 * switch is a person's, so there is nobody it could be granted to. The route records both on the trail.
 */
export class IsolationRefusedError extends Error {
  /**
   * `forOwner`: the switch refused is the Bot's owner's, asked while somebody else (an administrator) edits it, so the
   * sentence names the owner rather than telling the editor their own switch is off.
   */
  constructor(
    readonly reason: "capability" | "unowned",
    options: { forOwner?: boolean } = {},
  ) {
    super(
      reason === "unowned"
        ? "This Bot doesn't belong to a person, so it can't have a computer of its own."
        : options.forOwner
          ? "An admin has turned off \"Isolated Bots\" for this Bot's owner, so it can't have a computer of its own."
          : capabilityRefusal("isolatedComputers"),
    );
    this.name = "IsolationRefusedError";
  }
}

/**
 * Refuse a Bot of its own to somebody without "Isolated Bots".
 *
 * Here rather than only at the route, so every caller of the store meets it, as publishing a Team Bot
 * does. Asked only of a request that turns isolation ON: turning it off is always allowed, and an
 * absent field changes nothing.
 *
 * Before any transaction opens. The answer reads the switches on a pooled connection of its own, and
 * borrowing a second one while a transaction holds the first is how `getWithin`'s deadlock happens.
 */
async function requireMayIsolate(actor: AgentActor) {
  if (!(await mayIsolate(actor.id))) {
    throw new IsolationRefusedError("capability");
  }
}

/**
 * Refuse a computer of its own to a Bot whose OWNER lacks "Isolated Bots", whoever is editing it.
 *
 * The owner's switch is the one that decides at run time (`runsIsolated` in isolation.ts), so it is the one asked here:
 * asking the editor let an administrator tick Isolated on somebody's Bot whose owner lacks the switch, the save
 * succeeded, and the Bot never ran isolated. Read before the transaction, for the reason `requireMayIsolate` gives. An
 * unknown Bot, and one that belongs to nobody, are refused inside, each for its own reason.
 */
async function requireOwnerMayIsolate(
  database: Database,
  actor: AgentActor,
  agentId: string,
) {
  const [row] = await database
    .select({ ownerUserId: agentProfiles.ownerUserId })
    .from(agentProfiles)
    .where(eq(agentProfiles.agentId, agentId))
    .limit(1);
  const owner = row?.ownerUserId;
  if (!owner || (await mayIsolate(owner))) return;
  throw new IsolationRefusedError("capability", {
    forOwner: owner !== actor.id,
  });
}

const joinedProjection = {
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
};

function joinedProfiles(executor: DatabaseExecutor, actor: AgentActor) {
  return executor
    .select({
      ...joinedProjection,
      // A Team Bot an administrator put in this person's sidebar.
      assignedToMe: sql<boolean>`${assignedToActor(actor.id, agents.id)}`,
    })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .leftJoin(
      agentPreferences,
      and(
        eq(agentPreferences.agentId, agents.id),
        eq(agentPreferences.userId, actor.id),
      ),
    )
    .leftJoin(deploymentPackages, eq(deploymentPackages.id, agents.packageId));
}

function accessFilter(actor: AgentActor) {
  if (actor.role === "admin") return undefined;

  return or(
    eq(agentProfiles.visibility, "public"),
    eq(agentProfiles.ownerUserId, actor.id),
    // A private Bot its owner published to the team, to this person, or to a group they are in.
    teamBotAccess(actor.id, agentProfiles.agentId),
  );
}

function mapProfile(
  row: Awaited<
    ReturnType<ReturnType<typeof joinedProfiles>["execute"]>
  >[number],
): AgentProfile {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    roleDescription: row.roleDescription,
    avatarSeed: row.avatarSeed,
    avatarDesign: parseStoredBotAvatarDesign(row.avatarDesign),
    visibility: row.visibility,
    ownerUserId: row.ownerUserId,
    // Fresh personal starters are editable defaults, even though the package seeded them.
    systemOwned:
      row.packageId !== null &&
      (row.configuration as { personalStarter?: boolean } | null)
        ?.personalStarter !== true,
    hidden: row.hiddenAt !== null,
    pinned: row.pinnedAt !== null,
    assignedToMe: Boolean(row.assignedToMe),
    deletedAt: row.deletedAt,
    isolated: row.isolated,
    instructions: starterInstructionsOf(row),
    ...voiceSettingsOf(row.configuration),
    ...botImageSettingsOf(row.configuration),
  };
}

/** A personal starter's instructions, or null for any other Bot. See `AgentProfile.instructions`. */
function starterInstructionsOf(row: {
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: unknown;
}): string | null {
  const configuration = row.configuration as {
    personalStarter?: unknown;
  } | null;
  if (configuration?.personalStarter !== true) return null;
  return promptOf(configuration, "systemPrompt");
}

/**
 * The instruction a Bot runs on, read back out of its stored configuration.
 */
function promptOf(configuration: unknown, key: "systemPrompt"): string | null {
  if (!configuration || typeof configuration !== "object") return null;
  const prompt = (configuration as Record<string, unknown>)[key];
  if (typeof prompt !== "string") return null;
  const trimmed = prompt.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** What a coworker is, and what it runs on: the two `agents` columns a copy has to reproduce. */
export type AgentRun = {
  type: "built_in";
  configuration: Record<string, unknown>;
};

/**
 * What a duplicate runs on, decided from what the original ran on.
 * Only built-in Bots with a non-empty `systemPrompt` can be duplicated.
 */
export function runForDuplicate(source: {
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: unknown;
}): AgentRun | null {
  const systemPrompt = promptOf(source.configuration, "systemPrompt");
  if (source.type === "built_in" && systemPrompt) {
    return { type: "built_in", configuration: { systemPrompt } };
  }
  return null;
}

async function findAccessibleProfile(
  executor: DatabaseExecutor,
  actor: AgentActor,
  id: string,
): Promise<AgentProfile | null> {
  const [row] = await joinedProfiles(executor, actor).where(
    and(
      eq(agents.id, id),
      isNull(agentProfiles.deletedAt),
      accessFilter(actor),
    ),
  );
  return row ? mapProfile(row) : null;
}

async function lockProfileMutationRows(executor: DatabaseExecutor, id: string) {
  await executor
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.id, id))
    .for("update");
  await executor
    .select({ agentId: agentProfiles.agentId })
    .from(agentProfiles)
    .where(eq(agentProfiles.agentId, id))
    .for("update");
}

/**
 * Share-lock a profile so it stays readable to concurrent callers but cannot be deleted or renamed
 * until this transaction ends. `lockProfileMutationRows` takes the exclusive counterpart, so a
 * deletion racing a reference blocks here instead of committing underneath it.
 */
async function lockProfileReadRow(executor: DatabaseExecutor, id: string) {
  await executor
    .select({ agentId: agentProfiles.agentId })
    .from(agentProfiles)
    .where(eq(agentProfiles.agentId, id))
    .for("share");
}

function requireManageable(actor: AgentActor, profile: AgentProfile) {
  if (profile.systemOwned) throw new ProtectedAgentError(profile.id);
  if (!canManageAgent(actor, profile)) {
    throw new AgentNotManageableError(profile.id);
  }
}

function newAgentId() {
  return `agent_${crypto.randomUUID()}`;
}

/** Hiding a Team Bot an administrator assigned to this person, which they cannot do. */
export class AgentAssignedError extends Error {
  constructor(_id: string) {
    super("This Bot was assigned to you by an admin and can't be hidden.");
    this.name = "AgentAssignedError";
  }
}

export function createAgentProfileStore(database: Database): AgentProfileStore {
  return {
    async list(actor, hidden = false) {
      const rows = await joinedProfiles(database, actor).where(
        and(
          isNull(agentProfiles.deletedAt),
          accessFilter(actor),
          hidden
            ? isNotNull(agentPreferences.hiddenAt)
            : isNull(agentPreferences.hiddenAt),
        ),
      );
      return rows.map(mapProfile);
    },

    get(actor, id) {
      return findAccessibleProfile(database, actor, id);
    },

    async getWithin(executor, actor, id) {
      await lockProfileReadRow(executor, id);
      return findAccessibleProfile(executor, actor, id);
    },

    async create(actor, input) {
      if (input.isolated === true) await requireMayIsolate(actor);
      return database.transaction(async (transaction) => {
        const id = newAgentId();
        const systemPrompt = (
          input.systemPrompt ?? input.roleDescription
        ).trim();
        await transaction.insert(agents).values({
          id,
          name: input.name,
          type: "built_in",
          configuration: {
            systemPrompt,
            ...voiceConfigurationOf(input),
            ...botImageConfigurationOf(input),
          },
        });
        await transaction.insert(agentProfiles).values({
          agentId: id,
          ownerUserId: actor.id,
          title: input.title,
          roleDescription: input.roleDescription,
          avatarSeed: id,
          avatarDesign: input.avatarDesign ?? null,
          visibility: input.visibility,
          isolated: input.isolated === true,
        });

        const profile = await findAccessibleProfile(transaction, actor, id);
        if (!profile) throw new AgentNotFoundError(id);
        return profile;
      });
    },

    async update(actor, id, input) {
      if (input.isolated === true)
        await requireOwnerMayIsolate(database, actor, id);
      return database.transaction(
        async (transaction) => {
          await lockProfileMutationRows(transaction, id);
          const profile = await findAccessibleProfile(transaction, actor, id);
          if (!profile) throw new AgentNotFoundError(id);
          /*
           * Before the manage check, so a tenant package's Bot is refused for what was asked of it
           * rather than with the general "built in and can't be changed", and the trail can say so.
           */
          if (
            input.isolated === true &&
            (profile.systemOwned || profile.ownerUserId === null)
          ) {
            throw new IsolationRefusedError("unowned");
          }
          requireManageable(actor, profile);

          const updatedAt = new Date();
          const [row] = await transaction
            .select({ configuration: agents.configuration, type: agents.type })
            .from(agents)
            .where(eq(agents.id, id))
            .limit(1);
          const previous = (row?.configuration ?? {}) as Record<
            string,
            unknown
          >;
          const starter = previous.personalStarter === true;
          const described = input.roleDescription !== profile.roleDescription;
          const instructed =
            starter &&
            row !== undefined &&
            input.instructions !== undefined &&
            input.instructions !== profile.instructions;
          const configuration: Record<string, unknown> = {
            ...previous,
            ...(!starter && row?.type === "built_in" && described
              ? { systemPrompt: input.roleDescription }
              : {}),
            ...(instructed ? { systemPrompt: input.instructions } : {}),
          };

          // Absent leaves each voice/image setting alone; null clears it.
          applyVoiceSettings(configuration, input);
          applyBotImageSettings(configuration, input);

          await transaction
            .update(agents)
            .set({ name: input.name, configuration, updatedAt })
            .where(eq(agents.id, id));
          await transaction
            .update(agentProfiles)
            .set({
              title: input.title,
              roleDescription: input.roleDescription,
              visibility: input.visibility,
              // Absent leaves it alone; see `CreateAgentInput.isolated`.
              ...(input.isolated === undefined
                ? {}
                : { isolated: input.isolated }),
              // Absent leaves it alone; null clears to seed-derived default.
              ...(input.avatarDesign === undefined
                ? {}
                : { avatarDesign: input.avatarDesign }),
              updatedAt,
            })
            .where(eq(agentProfiles.agentId, id));

          const updated = await findAccessibleProfile(transaction, actor, id);
          if (!updated) throw new AgentNotFoundError(id);
          return updated;
        },
        { isolationLevel: "read committed" },
      );
    },

    async updateAvatarDesign(actor, id, avatarDesign, options) {
      return database.transaction(
        async (transaction) => {
          await lockProfileMutationRows(transaction, id);
          const profile = await findAccessibleProfile(transaction, actor, id);
          if (!profile) throw new AgentNotFoundError(id);
          requireManageable(actor, profile);

          const updatedAt = new Date();
          const whereClause = options?.onlyIfUnset
            ? and(
                eq(agentProfiles.agentId, id),
                isNull(agentProfiles.avatarDesign),
              )
            : eq(agentProfiles.agentId, id);

          await transaction
            .update(agentProfiles)
            .set({ avatarDesign, updatedAt })
            .where(whereClause);

          const updated = await findAccessibleProfile(transaction, actor, id);
          if (!updated) throw new AgentNotFoundError(id);
          return updated;
        },
        { isolationLevel: "read committed" },
      );
    },

    async duplicate(actor, id) {
      /*
       * A copy is the duplicator's Bot, so it keeps a computer of its own only if they may give it
       * one. Asked up front for the reason `requireMayIsolate` gives, and answered for every
       * duplicate rather than only an isolated source's, because the source is read inside.
       */
      const mayKeepIsolated = await mayIsolate(actor.id);
      return database.transaction(async (transaction) => {
        const source = await findAccessibleProfile(transaction, actor, id);
        if (!source) throw new AgentNotFoundError(id);

        /*
         * The stored row, because a profile does not carry what a copy has to reproduce.
         *
         * `AgentProfile` projects `endpoint` out of the configuration and nothing else, which is all
         * an edit form needs and half of what this needs: a `built_in` coworker has no endpoint and
         * a prompt instead. Read here rather than widened into the profile, so the DTO every surface
         * gets does not start carrying a Bot's instructions. Inside the transaction, and after the
         * access check, so this cannot read a row the caller may not see.
         */
        const [stored] = await transaction
          .select({ type: agents.type, configuration: agents.configuration })
          .from(agents)
          .where(eq(agents.id, id))
          .limit(1);
        if (!stored) throw new AgentNotFoundError(id);

        const run = runForDuplicate(stored);
        if (!run) {
          throw new AgentNotFoundError(id);
        }
        const duplicateId = newAgentId();
        await transaction.insert(agents).values({
          id: duplicateId,
          name: source.name,
          type: run.type,
          configuration: run.configuration,
        });
        const copiedDesign =
          source.avatarDesign ?? deriveSeededBotAvatarDesign(source.avatarSeed);
        await transaction.insert(agentProfiles).values({
          agentId: duplicateId,
          ownerUserId: actor.id,
          title: source.title,
          roleDescription: source.roleDescription,
          avatarSeed: duplicateId,
          avatarDesign: copiedDesign,
          visibility: "private",
          isolated: source.isolated && mayKeepIsolated,
        });

        const duplicate = await findAccessibleProfile(
          transaction,
          actor,
          duplicateId,
        );
        if (!duplicate) throw new AgentNotFoundError(duplicateId);
        return duplicate;
      });
    },

    setHidden(actor, id, hidden) {
      return database.transaction(async (transaction) => {
        const profile = await findAccessibleProfile(transaction, actor, id);
        if (!profile) throw new AgentNotFoundError(id);
        // An administrator put this Team Bot in this person's sidebar; it stays there.
        if (hidden) {
          const [assigned] = await transaction
            .select({ agentId: teamBotPublications.agentId })
            .from(teamBotPublications)
            .where(
              and(
                eq(teamBotPublications.agentId, id),
                sql`${assignedCondition(actor.id)}`,
              ),
            )
            .limit(1);
          if (assigned) throw new AgentAssignedError(id);
        }

        await transaction
          .insert(agentPreferences)
          .values({
            userId: actor.id,
            agentId: id,
            hiddenAt: hidden ? new Date() : null,
          })
          .onConflictDoUpdate({
            target: [agentPreferences.userId, agentPreferences.agentId],
            set: { hiddenAt: hidden ? new Date() : null },
          });
      });
    },

    /*
     * The same row as hiding, one column over, and the upsert sets only its own column: pinning a
     * hidden coworker keeps it hidden, and it comes back pinned when it is unhidden. Two people, or
     * two tabs, pinning at once meet on the (user, agent) primary key, so the second write updates
     * the row the first one made instead of failing.
     */
    setPinned(actor, id, pinned) {
      return database.transaction(async (transaction) => {
        const profile = await findAccessibleProfile(transaction, actor, id);
        if (!profile) throw new AgentNotFoundError(id);

        await transaction
          .insert(agentPreferences)
          .values({
            userId: actor.id,
            agentId: id,
            pinnedAt: pinned ? new Date() : null,
          })
          .onConflictDoUpdate({
            target: [agentPreferences.userId, agentPreferences.agentId],
            set: { pinnedAt: pinned ? new Date() : null },
          });
      });
    },

    softDelete(actor, id) {
      return database.transaction(
        async (transaction) => {
          await lockProfileMutationRows(transaction, id);
          const profile = await findAccessibleProfile(transaction, actor, id);
          if (!profile) throw new AgentNotFoundError(id);
          requireManageable(actor, profile);

          const deletedAt = new Date();
          await transaction
            .update(agentProfiles)
            .set({ deletedAt, updatedAt: deletedAt })
            .where(eq(agentProfiles.agentId, id));
        },
        { isolationLevel: "read committed" },
      );
    },
  };
}
