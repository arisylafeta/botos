import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  agents as agentTable,
  channelAgents,
  channels as channelTable,
  deploymentPackages,
  pluginGrants,
  skills as skillTable,
  skillTools,
} from "../db/schema";
import type {
  LoadedTenantPackage,
  PackageStatusReader,
  TenantAgent,
  TenantChannel,
  TenantPackage,
} from "./types";

const PACKAGE_GRANT = "tenant-package";

type PackageTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function syncPackageChannelsAndSkills(
  transaction: PackageTransaction,
  input: {
    packageId: string;
    bundledPersonal: boolean;
    agents: TenantAgent[];
    channels: TenantChannel[];
    tenantPackage: LoadedTenantPackage;
  },
): Promise<void> {
  const { packageId, bundledPersonal, agents, channels, tenantPackage } = input;

  for (const channel of channels) {
    const [ownedChannel] = await transaction
      .insert(channelTable)
      .values({
        id: channel.id,
        name: channel.name,
        description: channel.description,
        allowedGroups: channel.allowedGroups,
        packageId,
      })
      .onConflictDoUpdate({
        target: channelTable.id,
        setWhere: eq(channelTable.packageId, packageId),
        set: {
          name: channel.name,
          description: channel.description,
          allowedGroups: channel.allowedGroups,
          packageId,
          updatedAt: new Date(),
        },
      })
      .returning({ id: channelTable.id });

    if (!ownedChannel) {
      throw new Error(
        `Tenant package channel "${channel.id}" collides with a channel this package does not own`,
      );
    }

    await transaction
      .delete(channelAgents)
      .where(eq(channelAgents.channelId, channel.id));
    if (channel.permittedAgents.length) {
      await transaction.insert(channelAgents).values(
        channel.permittedAgents.map((agentId) => ({
          channelId: channel.id,
          agentId,
        })),
      );
    }
  }

  const wantedBy = new Map<string, string[]>();
  for (const agent of agents) {
    for (const slug of agent.skills) {
      wantedBy.set(slug, [...(wantedBy.get(slug) ?? []), agent.id]);
    }
  }
  if (!bundledPersonal || agents.length > 0) {
    await transaction.delete(pluginGrants).where(
      and(
        eq(pluginGrants.kind, "skill"),
        eq(pluginGrants.grantedBy, PACKAGE_GRANT),
        inArray(
          pluginGrants.agentId,
          transaction
            .select({ id: agentTable.id })
            .from(agentTable)
            .where(
              and(
                eq(agentTable.packageId, packageId),
                bundledPersonal
                  ? inArray(
                      agentTable.id,
                      agents.map(({ id }) => id),
                    )
                  : undefined,
              ),
            ),
        ),
      ),
    );
  }

  for (const skill of tenantPackage.skills) {
    const [seeded] = await transaction
      .insert(skillTable)
      .values({
        id: skill.slug,
        ownerUserId: null,
        slug: skill.slug,
        title: skill.title,
        summary: skill.summary,
        instructions: skill.instructions,
        origin: "catalogue",
        installedBy: null,
      })
      .onConflictDoUpdate({
        target: skillTable.slug,
        setWhere: eq(skillTable.origin, "catalogue"),
        set: {
          title: skill.title,
          summary: skill.summary,
          instructions: skill.instructions,
          updatedAt: new Date(),
        },
      })
      .returning({ id: skillTable.id });

    if (!seeded) {
      console.warn(
        JSON.stringify({
          type: "package-skill-skipped",
          slug: skill.slug,
          reason:
            "a skill written in this deployment already answers to that name, and it keeps it",
        }),
      );
      continue;
    }

    await transaction
      .delete(skillTools)
      .where(eq(skillTools.skillId, seeded.id));
    if (skill.tools.length > 0) {
      await transaction.insert(skillTools).values(
        skill.tools.map((ref) => ({
          skillId: seeded.id,
          ref,
          declaredBy: null,
        })),
      );
    }

    const agentIds = wantedBy.get(skill.slug) ?? [];
    if (agentIds.length > 0) {
      await transaction
        .insert(pluginGrants)
        .values(
          agentIds.map((agentId) => ({
            kind: "skill",
            ref: seeded.id,
            agentId,
            grantedBy: PACKAGE_GRANT,
          })),
        )
        .onConflictDoUpdate({
          target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
          set: { updatedAt: new Date() },
        });
    }
  }
}

export async function deploymentNameOf(
  database: Database,
  tenantPackage: Pick<TenantPackage, "tenantId" | "formerTenantIds">,
): Promise<string> {
  if (tenantPackage.formerTenantIds.length === 0) return tenantPackage.tenantId;
  const rows = await database
    .select({ tenantId: deploymentPackages.tenantId })
    .from(deploymentPackages)
    .where(inArray(deploymentPackages.tenantId, tenantPackage.formerTenantIds));
  const present = new Set(rows.map((row) => row.tenantId));
  return (
    tenantPackage.formerTenantIds.find((id) => present.has(id)) ??
    tenantPackage.tenantId
  );
}

export function createPackageStatusReader(
  database: Database,
): PackageStatusReader {
  return {
    active: async () => {
      const [tenantPackage] = await database
        .select()
        .from(deploymentPackages)
        .orderBy(desc(deploymentPackages.loadedAt))
        .limit(1);
      return tenantPackage
        ? {
            tenantId: tenantPackage.tenantId,
            sourcePath: tenantPackage.sourcePath,
            checksum: tenantPackage.checksum,
            loadedAt: tenantPackage.loadedAt.toISOString(),
          }
        : null;
    },
  };
}
