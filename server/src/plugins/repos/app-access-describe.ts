import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  agentProfiles,
  appAccessRequests,
  brokeredConnections,
  credentials as credentialRows,
  mcpUserCredentials,
  teamBotConsentDefaults,
  teamBotConsents,
  teamBotPublications,
} from "../../db/schema";
import { brokeredProvenance } from "../access";
import {
  type AppAccessFacts,
  accountOf,
  appAccessState,
  connectOf,
  ownerGrantsOf,
  REQUEST_KIND_FOR,
  unavailableReason,
} from "../app-access";
import {
  type AppCandidate,
  type AppDirectory,
  type AppInspection,
  createAppCandidateHelpers,
  heldPerPerson,
  type SharedAudienceCheck,
} from "./app-access-candidates";
import type { StoreContext } from "./context";
import { iso } from "./tool-helpers";

export type { AppCandidate, AppDirectory, AppInspection, SharedAudienceCheck };
export { heldPerPerson };

export function createAppAccessHelpers(ctx: StoreContext) {
  const { database, brokerProvider } = ctx;
  const candidates = createAppCandidateHelpers(ctx);

  async function connectionFacts(apps: AppCandidate[], userId: string | null) {
    const toolkits = [
      ...new Set(apps.map((app) => app.toolkit).filter((t) => t !== null)),
    ] as string[];
    const heldIds = apps
      .filter((app) => heldPerPerson(app) && app.present)
      .flatMap((app) => app.rowIds);
    const fact = (row: {
      verified: boolean;
      probeAction: string | null;
      connectedAt: Date | null;
    }) => ({
      usable: !(row.probeAction !== null && !row.verified),
      connectedAt: iso(row.connectedAt),
    });
    const [personal, deployment, held] = await Promise.all([
      userId && toolkits.length > 0
        ? database
            .select({
              app: brokeredConnections.app,
              verified: brokeredConnections.verified,
              probeAction: brokeredConnections.probeAction,
              connectedAt: brokeredConnections.connectedAt,
            })
            .from(brokeredConnections)
            .where(
              and(
                eq(brokeredConnections.provider, brokerProvider),
                eq(brokeredConnections.holder, "person"),
                eq(brokeredConnections.userId, userId),
                inArray(brokeredConnections.app, toolkits),
              ),
            )
        : [],
      toolkits.length > 0
        ? database
            .select({
              app: brokeredConnections.app,
              verified: brokeredConnections.verified,
              probeAction: brokeredConnections.probeAction,
              connectedAt: brokeredConnections.connectedAt,
            })
            .from(brokeredConnections)
            .where(
              and(
                eq(brokeredConnections.provider, brokerProvider),
                eq(brokeredConnections.holder, "deployment"),
                inArray(brokeredConnections.app, toolkits),
              ),
            )
        : [],
      userId && heldIds.length > 0
        ? database
            .select({
              serverId: mcpUserCredentials.serverId,
              revokedAt: credentialRows.revokedAt,
              connectedAt: mcpUserCredentials.connectedAt,
            })
            .from(mcpUserCredentials)
            .innerJoin(
              credentialRows,
              eq(credentialRows.id, mcpUserCredentials.credentialId),
            )
            .where(
              and(
                eq(mcpUserCredentials.userId, userId),
                inArray(mcpUserCredentials.serverId, heldIds),
              ),
            )
        : [],
    ]);
    return {
      personalBrokered: new Map(personal.map((row) => [row.app, fact(row)])),
      deploymentBrokered: new Map(
        deployment.map((row) => [row.app, fact(row)]),
      ),
      personalHeld: new Map(
        held.map((row) => [
          row.serverId,
          { usable: row.revokedAt === null, connectedAt: iso(row.connectedAt) },
        ]),
      ),
    };
  }

  async function describe(
    apps: AppCandidate[],
    input: {
      userId: string | null;
      agentId: string;
      composioConfigured: boolean;
      sharedAudience?: SharedAudienceCheck;
      ownerGrantsAllowed?: boolean;
    },
  ): Promise<AppInspection[]> {
    const { userId } = input;
    const [teamOwnerRow, botOwnerRow] = await Promise.all([
      userId
        ? database
            .select({ ownerUserId: agentProfiles.ownerUserId })
            .from(teamBotPublications)
            .innerJoin(
              agentProfiles,
              eq(agentProfiles.agentId, teamBotPublications.agentId),
            )
            .where(
              and(
                eq(teamBotPublications.agentId, input.agentId),
                isNull(agentProfiles.deletedAt),
              ),
            )
            .limit(1)
        : [],
      userId && input.ownerGrantsAllowed !== false
        ? database
            .select({ ownerUserId: agentProfiles.ownerUserId })
            .from(agentProfiles)
            .where(
              and(
                eq(agentProfiles.agentId, input.agentId),
                isNull(agentProfiles.deletedAt),
              ),
            )
            .limit(1)
        : [],
    ]);
    const rawTeamOwner = teamOwnerRow[0]?.ownerUserId ?? null;
    const owner = rawTeamOwner && rawTeamOwner !== userId ? rawTeamOwner : null;
    const mayGiveOwn =
      userId !== null &&
      input.ownerGrantsAllowed !== false &&
      (botOwnerRow[0]?.ownerUserId ?? null) === userId;

    const [grants, connections, ownerConnections, consented, pending] =
      await Promise.all([
        candidates.grantsByServer(input.agentId),
        connectionFacts(apps, userId),
        owner ? connectionFacts(apps, owner) : null,
        owner && userId
          ? Promise.all([
              database
                .select({ serverId: teamBotConsents.serverId })
                .from(teamBotConsents)
                .where(
                  and(
                    eq(teamBotConsents.userId, userId),
                    eq(teamBotConsents.agentId, input.agentId),
                  ),
                ),
              database
                .select({ serverId: teamBotConsentDefaults.serverId })
                .from(teamBotConsentDefaults)
                .where(eq(teamBotConsentDefaults.userId, userId)),
            ]).then(([a, b]) => new Set([...a, ...b].map((r) => r.serverId)))
          : new Set<string>(),
        userId && apps.length > 0
          ? database
              .select({
                id: appAccessRequests.id,
                appKey: appAccessRequests.appKey,
                kind: appAccessRequests.kind,
                createdAt: appAccessRequests.createdAt,
              })
              .from(appAccessRequests)
              .where(
                and(
                  eq(appAccessRequests.requestedBy, userId),
                  eq(appAccessRequests.status, "pending"),
                  inArray(
                    appAccessRequests.appKey,
                    apps.map((a) => a.key),
                  ),
                  or(
                    eq(appAccessRequests.agentId, input.agentId),
                    isNull(appAccessRequests.agentId),
                  ),
                ),
              )
              .orderBy(asc(appAccessRequests.createdAt))
          : [],
      ]);

    const personalIn = (
      found: Awaited<ReturnType<typeof connectionFacts>>,
      app: AppCandidate,
    ) =>
      brokeredProvenance(app.provider) && app.toolkit
        ? found.personalBrokered.get(app.toolkit)
        : heldPerPerson(app)
          ? app.rowIds
              .map((id) => found.personalHeld.get(id))
              .find((value) => value !== undefined)
          : undefined;

    return Promise.all(
      apps.map(async (app) => {
        const ids = [app.key, ...app.rowIds];
        const held = ids.flatMap((id) => {
          const grant = grants.get(id);
          return grant ? [grant] : [];
        });
        const givenByOwner =
          held.length > 0 && held.every((grant) => !grant.byAdmin);
        const teamAccount = app.toolkit
          ? connections.deploymentBrokered.get(app.toolkit)
          : undefined;
        const sharedUsable = teamAccount?.usable === true;
        const own = personalIn(connections, app);
        const owners =
          ownerConnections && !givenByOwner
            ? personalIn(ownerConnections, app)
            : undefined;
        const personal = owners ?? own;
        const known: AppAccessFacts = {
          provider: app.provider,
          present: app.present,
          composioConfigured: input.composioConfigured,
          authScheme: app.authScheme,
          listedConnect: app.listedConnect,
          accountMode: app.accountMode,
          catalogueAuth: app.auth,
          hasCredential: app.hasCredential,
          granted: held.length > 0,
          ownerGrants: app.ownerGrants,
          mayGiveOwn,
          personal: personal === undefined ? null : { usable: personal.usable },
          shared: teamAccount ? { usable: sharedUsable } : null,
          sharedAdmitted: null,
        };
        const account = accountOf(known);
        const facts: AppAccessFacts =
          account === "shared" &&
          sharedUsable &&
          known.granted &&
          userId &&
          input.sharedAudience &&
          app.answeringId
            ? {
                ...known,
                sharedAdmitted: await input.sharedAudience({
                  botId: input.agentId,
                  serverId: app.answeringId,
                  actorId: userId,
                }),
              }
            : known;
        const state = appAccessState(facts);
        const holder = owners !== undefined ? "owner" : "you";
        const requestKind = REQUEST_KIND_FOR[state];
        const request =
          requestKind === null
            ? undefined
            : pending.find(
                (row) => row.appKey === app.key && row.kind === requestKind,
              );
        return {
          access: {
            key: app.key,
            displayName: app.title,
            logo: app.logo,
            provider: app.provider,
            account,
            connect: connectOf(facts),
            authScheme: brokeredProvenance(app.provider)
              ? app.authScheme
              : null,
            accountMode: app.accountMode,
            state,
            unavailable: unavailableReason(facts),
            accountHolder: account === "personal" ? holder : null,
            asksFirst:
              state === "ready" &&
              account === "personal" &&
              holder === "you" &&
              owner !== null &&
              !ids.some((id) => consented.has(id)),
            granted: facts.granted,
            ownerGrants: ownerGrantsOf(facts),
            givenByOwner,
            needsConnect:
              state === "owner_grantable" &&
              account === "personal" &&
              !facts.personal?.usable,
            connectedAt:
              account === "shared"
                ? (teamAccount?.connectedAt ?? null)
                : account === "personal"
                  ? (personal?.connectedAt ?? null)
                  : null,
            requestKind,
            request: request
              ? {
                  id: request.id,
                  kind: request.kind,
                  createdAt: iso(request.createdAt) ?? "",
                }
              : null,
          },
          unavailable: unavailableReason(facts),
          answeringId: app.answeringId,
          rowIds: app.rowIds,
          toolkit: app.toolkit,
          entry: app.entry,
          sharedUsable,
          vouched: app.vouched,
        };
      }),
    );
  }

  return {
    ...candidates,
    connectionFacts,
    describe,
  };
}
