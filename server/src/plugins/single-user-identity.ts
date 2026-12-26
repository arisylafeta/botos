import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { brokeredConnections, brokeredIdentities } from "../db/schema";
import { type BrokerProvider, DEV_ACTOR_ID } from "./connector-types";

/**
 * Assigns a single-user deployment a unique vendor identity (`dev-local-user:<random>`)
 * so deployments sharing a broker key never collide at the vendor.
 */
export async function ensureSingleUserIdentity(
  database: Pick<Database, "transaction">,
  input: { singleUser: boolean; provider: BrokerProvider | null },
  random: () => string = () => randomBytes(16).toString("base64url"),
): Promise<string | null> {
  const { provider } = input;
  if (!input.singleUser || !provider) return null;

  const { kept, retired } = await database.transaction(async (transaction) => {
    await transaction
      .insert(brokeredIdentities)
      .values({
        provider,
        userId: DEV_ACTOR_ID,
        vendorUserId: `${DEV_ACTOR_ID}:${random()}`,
      })
      .onConflictDoNothing();
    const retiredRows = await transaction
      .delete(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, provider),
          eq(brokeredConnections.holder, "person"),
          eq(brokeredConnections.userId, DEV_ACTOR_ID),
          eq(brokeredConnections.vendorUserId, DEV_ACTOR_ID),
        ),
      )
      .returning({ app: brokeredConnections.app });
    return {
      kept: await filedUnder(transaction, provider, DEV_ACTOR_ID),
      retired: retiredRows.map((row) => row.app),
    };
  });
  if (!kept) {
    throw new Error(
      "This deployment's identity at its connected-app broker was written and then could not be read back, so the server stopped rather than file accounts under a name it cannot find again.",
    );
  }
  if (retired.length > 0) {
    console.warn(
      JSON.stringify({
        type: "single-user-connections-retired",
        provider,
        apps: retired.sort(),
        note: "These apps were connected under dev-local-user, the name every single-user Supabots shared at this broker, and this deployment now has its own. Their records here were removed and nothing was ended at the broker, because other deployments on the same key may be using those accounts. Each app reads as not connected until it is connected again.",
      }),
    );
  }
  return kept;
}

export async function filedUnder(
  database: Pick<Database, "select">,
  provider: BrokerProvider,
  userId: string,
): Promise<string | null> {
  const [row] = await database
    .select({ vendorUserId: brokeredIdentities.vendorUserId })
    .from(brokeredIdentities)
    .where(
      and(
        eq(brokeredIdentities.provider, provider),
        eq(brokeredIdentities.userId, userId),
      ),
    )
    .limit(1);
  return row?.vendorUserId ?? null;
}
