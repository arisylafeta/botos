import { and, eq, isNull } from "drizzle-orm";
import {
  type AuditStore,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { skills } from "../db/schema/plugins";
import { currentEdition } from "../edition";
import {
  DEFAULT_APPS_SETTING,
  type DefaultAppsMemory,
  GRANTED_BY,
  type PersonalDefaultsDeps,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  skillsGivenSetting,
} from "./personal-defaults-db";

export {
  DEFAULT_APPS_SETTING,
  type DefaultAppsMemory,
  type PersonalDefaultsDeps,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  skillsGivenSetting,
};

type Store = {
  refreshTools(serverId: string, actorId?: string): Promise<{ tools: number }>;
  grant(
    kind: "mcp" | "skill",
    ref: string,
    agentId: string,
    by: string,
    as?: "admin" | "owner",
  ): Promise<void>;
  grantTools(
    app: string,
    refs: string[],
    agentId: string,
    by: string,
  ): Promise<void>;
  listForAgent(agentId: string): Promise<unknown>;
  installSkill(input: {
    slug: string;
    by: string;
    autoGrant?: boolean;
  }): Promise<void>;
};

export const ALWAYS_ON_APP = "routines";
const ALWAYS_ON_BY = "openbot:always-on";

export function isAlwaysOn(ref: string): boolean {
  return ref === ALWAYS_ON_APP || ref.startsWith(`${ALWAYS_ON_APP}/`);
}

export const ALWAYS_ON_REFUSAL = "Routines are always on, for every Bot.";
export const EVERY_BOT_REFUSAL =
  "In Supabots Personal every Bot can use every app you connect. Turn the app off to take it from all of them.";
export const EVERY_BOT_ASKS_REFUSAL =
  "In Supabots Personal every Bot can ask your other Bots for help.";

async function grantEveryTool(
  store: Pick<Store, "grantTools">,
  deps: PersonalDefaultsDeps,
  apps: string[],
  bots: string[],
  by: string,
): Promise<void> {
  for (const app of apps) {
    const tools = await deps.tools(app);
    if (tools.length === 0) continue;
    const grantedBy = isAlwaysOn(app) ? ALWAYS_ON_BY : by;
    for (const bot of bots) {
      const held = await deps.granted(bot, app);
      const missing = tools
        .map((tool) => tool.ref)
        .filter((ref) => !held.has(ref))
        .sort();
      if (missing.length > 0)
        await store.grantTools(app, missing, bot, grantedBy);
    }
  }
}

async function giveEverySkillOnce(
  store: Pick<Store, "grant">,
  deps: PersonalDefaultsDeps,
  bots: string[],
): Promise<void> {
  if (currentEdition() !== "personal") return;
  for (const bot of bots) {
    if (await deps.skillsGiven(bot)) continue;
    const held = await deps.heldSkills(bot);
    for (const slug of await deps.skills()) {
      if (!held.has(slug)) await store.grant("skill", slug, bot, GRANTED_BY);
    }
    await deps.rememberSkillsGiven(bot);
  }
}

export async function ensurePersonalSkills(
  store: Pick<Store, "grant">,
  deps: PersonalDefaultsDeps,
): Promise<void> {
  await giveEverySkillOnce(store, deps, await deps.bots());
}

export async function ensurePersonalSkillsOwned(
  database: Pick<Database, "update">,
  person: { id: string; email: string },
  audit?: AuditStore,
): Promise<string[]> {
  if (currentEdition() !== "personal") return [];
  const owned = await database
    .update(skills)
    .set({ ownerUserId: person.id })
    .where(
      and(
        isNull(skills.ownerUserId),
        eq(skills.origin, "yours"),
        eq(skills.installedBy, person.email),
      ),
    )
    .returning({ slug: skills.slug });
  const slugs = owned.map((row) => row.slug).sort();
  if (slugs.length > 0 && audit) {
    await recordAuditEvent(audit, {
      eventType: "configuration.changed",
      targetType: "skill",
      initiator: DEPLOYMENT_INITIATOR,
      payload: { change: "skills_owned_personal", skills: slugs },
    });
  }
  return slugs;
}

export async function ensurePersonalLearning(
  deps: Pick<PersonalDefaultsDeps, "includeEveryBotInLearning">,
  audit?: AuditStore,
): Promise<string[]> {
  if (currentEdition() !== "personal") return [];
  const included = await deps.includeEveryBotInLearning();
  if (included.length > 0 && audit) {
    await recordAuditEvent(audit, {
      eventType: "configuration.changed",
      targetType: "learning",
      initiator: DEPLOYMENT_INITIATOR,
      payload: { change: "every_bot_included_personal", bots: included },
    });
  }
  return included;
}

async function everyBotApps(deps: PersonalDefaultsDeps): Promise<string[]> {
  return currentEdition() === "personal"
    ? await deps.servers()
    : [ALWAYS_ON_APP];
}

export async function ensureAlwaysOnApp(
  store: Pick<Store, "grantTools"> & {
    serverAddress(serverId: string): Promise<unknown>;
    addServer(input: { key: string; by: string }): Promise<unknown>;
    refreshOwnListings(): Promise<string[]>;
  },
  deps: PersonalDefaultsDeps,
): Promise<void> {
  if (!(await store.serverAddress(ALWAYS_ON_APP))) {
    await store.addServer({ key: ALWAYS_ON_APP, by: ALWAYS_ON_BY });
  }
  await store.refreshOwnListings();
  await grantEveryTool(
    store,
    deps,
    await everyBotApps(deps),
    await deps.bots(),
    GRANTED_BY,
  );
}

export const PERSONAL_DEFAULT_APPS: readonly string[] = Object.freeze([]);

type DefaultAppsStore = Pick<Store, "refreshTools"> & {
  serverAddress(serverId: string): Promise<unknown>;
  addServer(input: { key: string; by: string }): Promise<unknown>;
};

export async function ensurePersonalDefaultApps(
  store: DefaultAppsStore,
  deps: PersonalDefaultsDeps,
  memory: DefaultAppsMemory,
): Promise<string[]> {
  if (currentEdition() !== "personal") return [];
  const remembered = await memory.added();
  const waiting: string[] = [];
  const tinyfishConfigured = Boolean(process.env.TINYFISH_API_KEY?.trim());
  for (const app of PERSONAL_DEFAULT_APPS) {
    if (app === "parallel" && tinyfishConfigured) continue;
    let asked = false;
    if (!remembered.has(app)) {
      if (!(await store.serverAddress(app))) {
        asked = true;
        try {
          await store.addServer({ key: app, by: GRANTED_BY });
        } catch (error) {
          if (!(await store.serverAddress(app))) throw error;
        }
      }
      await memory.remember(app);
    }
    if (!(await store.serverAddress(app))) continue;
    if ((await deps.tools(app)).length > 0) continue;
    if (asked || (await store.refreshTools(app)).tools === 0) waiting.push(app);
  }
  return waiting;
}

export const DEFAULT_APPS_RETRY_MS: readonly number[] = Object.freeze([
  30_000, 60_000, 120_000, 300_000,
]);

export function startPersonalDefaultApps(
  store: DefaultAppsStore,
  deps: PersonalDefaultsDeps,
  memory: DefaultAppsMemory,
  retryMs: readonly number[] = DEFAULT_APPS_RETRY_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let warned = false;
  const warnOnce = (sentence: string) => {
    if (!warned) console.warn(sentence);
    warned = true;
  };
  const attempt = async (retry: number) => {
    try {
      const waiting = await ensurePersonalDefaultApps(store, deps, memory);
      if (waiting.length === 0) return;
      warnOnce(
        `${waiting.join(", ")} could not list its tools, so web search is not ready yet. Supabots will keep trying.`,
      );
    } catch (error) {
      warnOnce(
        `Supabots could not turn on its default apps (${reasonWithoutStatement(error)}). It will keep trying.`,
      );
    }
    if (stopped) return;
    const delay = retryMs[Math.min(retry, retryMs.length - 1)] ?? 300_000;
    timer = setTimeout(() => void attempt(retry + 1), delay);
    timer.unref?.();
  };
  void attempt(0);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

export function withPersonalDefaults<S extends Store>(
  store: S,
  deps: PersonalDefaultsDeps,
): S {
  const refresh = store.refreshTools;
  store.refreshTools = async function (
    this: S,
    serverId: string,
    actorId?: string,
  ) {
    const result = await refresh.call(this, serverId, actorId);
    if (currentEdition() === "personal") {
      await grantEveryTool(
        this,
        deps,
        [serverId],
        await deps.bots(),
        actorId || GRANTED_BY,
      );
    }
    return result;
  } as S["refreshTools"];
  const list = store.listForAgent;
  store.listForAgent = async function (this: S, agentId: string) {
    await grantEveryTool(
      this,
      deps,
      await everyBotApps(deps),
      [agentId],
      GRANTED_BY,
    );
    await giveEverySkillOnce(this, deps, [agentId]);
    if (currentEdition() === "personal") await deps.includeEveryBotInLearning();
    return list.call(this, agentId);
  } as S["listForAgent"];
  const install = store.installSkill;
  store.installSkill = async function (
    this: S,
    input: Parameters<S["installSkill"]>[0],
  ) {
    const fresh =
      input.autoGrant !== false &&
      currentEdition() === "personal" &&
      !(await deps.skillExists(input.slug));
    await install.call(this, input);
    if (fresh) {
      for (const bot of await deps.bots()) {
        await this.grant("skill", input.slug, bot, input.by || GRANTED_BY);
      }
    }
  } as S["installSkill"];
  return store;
}
