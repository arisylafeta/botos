import type { MiddlewareHandler } from "hono";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import { callerOf, singleUserRefusal } from "../request-trust";
import {
  type SingleUserAccess,
  singleUserEnabled,
} from "../security/trust-types";
import type { AppVariables, AuthenticatedActor } from "./guards";

export { singleUserEnabled };

export const DEV_ACTOR: AuthenticatedActor = {
  id: "dev-local-user",
  email: "dev@openbot.local",
  role: "admin",
};

type UserWriter = Pick<Database, "insert">;

export async function initializeDevActorUser(
  database: UserWriter,
  enabled: boolean,
): Promise<boolean> {
  if (!enabled) return false;

  const name = DEV_ACTOR.name ?? DEV_ACTOR.email;
  await database
    .insert(users)
    .values({
      id: DEV_ACTOR.id,
      email: DEV_ACTOR.email,
      name,
      emailVerified: false,
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        email: DEV_ACTOR.email,
        updatedAt: new Date(),
      },
    });

  return true;
}

/**
 * A guard that admits as {@link DEV_ACTOR} every request this machine's own person could have made:
 * from loopback, addressed to one of this machine's own names (`singleUserRefusal`).
 */
export function createDevRequireUser(
  access?: SingleUserAccess,
): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (context, next) => {
    const refused = singleUserRefusal(
      context.req.raw,
      callerOf(context),
      access,
    );
    if (refused) return context.json({ error: refused }, 403);
    context.set("actor", DEV_ACTOR);
    await next();
  };
}
