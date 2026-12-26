import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DEPLOYMENT_ROUTES } from "../computer/deployment-routes";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents as agentTable,
  channels as channelTable,
  deploymentPackages,
} from "../db/schema";
import {
  createPackageStatusReader,
  deploymentNameOf,
  syncPackageChannelsAndSkills,
} from "./sync-resources";
import type { LoadedTenantPackage } from "./types";

export { createPackageStatusReader, deploymentNameOf };

const PERSONAL_PACKAGE_PATH = fileURLToPath(
  new URL("../../defaults/personal", import.meta.url),
);
const PERSONAL_ASSISTANT = "personal-assistant";
const BUILT_IN_RUNTIME_NAME = "Supabots";

const EARLIER_STARTER_INSTRUCTIONS: readonly string[] = [
  "You are a personal assistant for one person. Help with their email, calendar, research, planning and everyday errands. Be clear and brief, and ask when something is ambiguous rather than guessing. When you send, buy, delete or post anything, say exactly what you are doing; OpenBot asks the person before it happens, so do not ask them yourself first. Never type a password yourself: ask the person to sign in, and wait for them.",
  "You are a personal assistant for one person. Help with their email, calendar, research, planning and everyday errands. Be clear and brief, and ask when something is ambiguous rather than guessing. Before you send, buy, delete or post anything, say exactly what you are about to do. Never type a password yourself: ask the person to sign in, and wait for them.",
];

function storedConfiguration(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

function personalStarterSeed(
  tenantPackage: LoadedTenantPackage,
  fresh: boolean,
) {
  const fallback = tenantPackage.agents.find(
    ({ id }) => id === PERSONAL_ASSISTANT,
  );
  const agents = tenantPackage.agents.filter(
    ({ id }) => id !== PERSONAL_ASSISTANT,
  );
  if (fresh && fallback) {
    const title = `Everyday life. Powered by ${BUILT_IN_RUNTIME_NAME}.`;
    agents.unshift({
      ...fallback,
      title,
      configuration: { ...fallback.configuration, personalStarter: true },
    });
  }
  const channels = tenantPackage.channels.flatMap((channel) => {
    if (channel.id === PERSONAL_ASSISTANT && !fresh) return [];
    return [channel];
  });
  return { agents, channels };
}

export async function synchronizeTenantPackage(
  database: Database,
  tenantPackage: LoadedTenantPackage,
) {
  return database.transaction(async (transaction) => {
    const reserved = await transaction
      .select({ id: agentTable.id })
      .from(agentTable)
      .where(inArray(agentTable.id, [...DEPLOYMENT_ROUTES]));
    if (reserved.length > 0) {
      const names = reserved.map((agent) => `"${agent.id}"`).join(", ");
      throw new Error(
        `Bot ${names} is reserved for a deployment route and cannot exist; rename or remove it before this deployment can start`,
      );
    }

    const bundledPersonal =
      resolve(tenantPackage.sourcePath) === PERSONAL_PACKAGE_PATH;
    const packageValues = {
      tenantId: tenantPackage.tenantId,
      sourcePath: tenantPackage.sourcePath,
      checksum: tenantPackage.checksum,
    };

    const [initial] = bundledPersonal
      ? await transaction
          .insert(deploymentPackages)
          .values(packageValues)
          .onConflictDoNothing({ target: deploymentPackages.tenantId })
          .returning()
      : [];
    const [deploymentPackage] = initial
      ? [initial]
      : await transaction
          .insert(deploymentPackages)
          .values(packageValues)
          .onConflictDoUpdate({
            target: deploymentPackages.tenantId,
            set: {
              sourcePath: tenantPackage.sourcePath,
              checksum: tenantPackage.checksum,
              loadedAt: new Date(),
            },
          })
          .returning();

    if (!deploymentPackage) {
      throw new Error("Tenant package could not be synchronized");
    }

    const formerPackages =
      tenantPackage.formerTenantIds.length > 0
        ? await transaction
            .select({ id: deploymentPackages.id })
            .from(deploymentPackages)
            .where(
              inArray(
                deploymentPackages.tenantId,
                tenantPackage.formerTenantIds,
              ),
            )
        : [];
    const formerPackageIds = formerPackages.map(({ id }) => id);

    if (formerPackageIds.length > 0) {
      await transaction
        .update(agentTable)
        .set({ packageId: deploymentPackage.id })
        .where(inArray(agentTable.packageId, formerPackageIds));
      await transaction
        .update(channelTable)
        .set({ packageId: deploymentPackage.id })
        .where(inArray(channelTable.packageId, formerPackageIds));
    }

    const freshPersonal = Boolean(initial && formerPackageIds.length === 0);
    const personal = bundledPersonal
      ? personalStarterSeed(tenantPackage, freshPersonal)
      : undefined;
    const agents = personal?.agents ?? tenantPackage.agents;
    const channels = personal?.channels ?? tenantPackage.channels;
    const omittedAgentIds = tenantPackage.omittedAgentIds;

    const description = tenantPackage.agents.find(
      ({ id }) => id === PERSONAL_ASSISTANT,
    )?.roleDescription;
    if (bundledPersonal && !freshPersonal && description) {
      const starters = await transaction
        .select({
          id: agentTable.id,
          type: agentTable.type,
          configuration: agentTable.configuration,
          roleDescription: agentProfiles.roleDescription,
        })
        .from(agentTable)
        .innerJoin(agentProfiles, eq(agentTable.id, agentProfiles.agentId))
        .where(
          and(
            eq(agentTable.packageId, deploymentPackage.id),
            eq(agentTable.id, PERSONAL_ASSISTANT),
            isNull(agentProfiles.ownerUserId),
          ),
        );
      for (const starter of starters) {
        const configuration = storedConfiguration(starter.configuration);
        if (configuration?.personalStarter !== true) continue;
        if (starter.roleDescription === description) continue;
        if (
          starter.type !== "built_in" ||
          configuration.systemPrompt !== starter.roleDescription
        )
          continue;
        await transaction
          .update(agentProfiles)
          .set({ roleDescription: description, updatedAt: new Date() })
          .where(eq(agentProfiles.agentId, starter.id));
      }
    }

    const shippedInstructions = tenantPackage.agents.find(
      ({ id }) => id === PERSONAL_ASSISTANT,
    )?.configuration.systemPrompt;
    if (
      bundledPersonal &&
      !freshPersonal &&
      typeof shippedInstructions === "string"
    ) {
      const starters = await transaction
        .select({
          id: agentTable.id,
          type: agentTable.type,
          configuration: agentTable.configuration,
        })
        .from(agentTable)
        .innerJoin(agentProfiles, eq(agentTable.id, agentProfiles.agentId))
        .where(
          and(
            eq(agentTable.packageId, deploymentPackage.id),
            eq(agentTable.id, PERSONAL_ASSISTANT),
            isNull(agentProfiles.ownerUserId),
          ),
        );
      for (const starter of starters) {
        const configuration = storedConfiguration(starter.configuration);
        if (
          configuration?.personalStarter !== true ||
          starter.type !== "built_in"
        )
          continue;
        const stored = configuration.systemPrompt;
        if (
          typeof stored !== "string" ||
          !EARLIER_STARTER_INSTRUCTIONS.includes(stored.trim())
        )
          continue;
        await transaction
          .update(agentTable)
          .set({
            configuration: {
              ...configuration,
              systemPrompt: shippedInstructions,
            },
            updatedAt: new Date(),
          })
          .where(eq(agentTable.id, starter.id));
      }
    }

    if (omittedAgentIds.length > 0) {
      const now = new Date();
      await transaction
        .update(agentProfiles)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            isNull(agentProfiles.ownerUserId),
            isNull(agentProfiles.deletedAt),
            inArray(
              agentProfiles.agentId,
              transaction
                .select({ id: agentTable.id })
                .from(agentTable)
                .where(
                  and(
                    eq(agentTable.packageId, deploymentPackage.id),
                    inArray(agentTable.id, omittedAgentIds),
                  ),
                ),
            ),
          ),
        );
    }

    for (const agent of agents) {
      const updatedAt = new Date();
      const [canonicalAgent] = await transaction
        .insert(agentTable)
        .values({
          id: agent.id,
          name: agent.name,
          type: agent.type,
          configuration: agent.configuration,
          packageId: deploymentPackage.id,
        })
        .onConflictDoUpdate({
          target: agentTable.id,
          setWhere: eq(agentTable.packageId, deploymentPackage.id),
          set: {
            name: agent.name,
            type: agent.type,
            configuration: agent.configuration,
            packageId: deploymentPackage.id,
            updatedAt,
          },
        })
        .returning({ id: agentTable.id });

      if (!canonicalAgent) {
        throw new Error(
          `Tenant package agent "${agent.id}" collides with a user-created agent`,
        );
      }

      const visibility =
        bundledPersonal && agent.configuration.personalStarter === true
          ? "private"
          : "public";
      const [profile] = await transaction
        .insert(agentProfiles)
        .values({
          agentId: canonicalAgent.id,
          ownerUserId: null,
          title: agent.title,
          roleDescription: agent.roleDescription,
          avatarSeed: agent.avatarSeed ?? canonicalAgent.id,
          visibility,
          deletedAt: null,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: agentProfiles.agentId,
          setWhere: isNull(agentProfiles.ownerUserId),
          set: {
            ownerUserId: null,
            title: agent.title,
            roleDescription: agent.roleDescription,
            avatarSeed: agent.avatarSeed ?? canonicalAgent.id,
            visibility,
            deletedAt: null,
            updatedAt,
          },
        })
        .returning({ agentId: agentProfiles.agentId });

      if (!profile) {
        throw new Error(
          `Tenant package agent "${agent.id}" collides with a user-owned profile`,
        );
      }
    }

    await syncPackageChannelsAndSkills(transaction, {
      packageId: deploymentPackage.id,
      bundledPersonal,
      agents,
      channels,
      tenantPackage,
    });

    return deploymentPackage;
  });
}
