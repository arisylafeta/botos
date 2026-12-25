import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import postgres from "postgres";
import type { DnsLookup } from "../src/agents/endpoint";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import {
  BG_AGENT_CREDENTIAL_PROVIDERS,
  BG_AGENT_PLUGIN_GRANT_KIND,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
  createBackgroundAgentRoutes,
  createBgAgentRegistryStore,
  createBotBackgroundAgentRoutes,
} from "../src/background-agents";
import { backgroundAgentWorkIn, workIn } from "../src/channels/working";
import {
  createCredentialStore,
  decryptCredentialForUse,
} from "../src/credentials";
import { applyMigrations } from "../src/db/apply-migrations";
import { createDatabase } from "../src/db/client";
import {
  actionCards,
  agentProfiles,
  agents,
  backgroundAgentHostCommands,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  credentials,
  pluginGrants,
  users,
} from "../src/db/schema";
import { checkRoster } from "./support/constraints";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const credentialStore = createCredentialStore(database);
const encryptionKey = randomBytes(32).toString("base64");

const auditLog: AuditEventInput[] = [];
const auditStore: AuditStore = {
  insert: async (event) => {
    auditLog.push(event);
  },
};

const dnsStub: DnsLookup = async (hostname) => {
  const lower = hostname.toLowerCase();
  if (lower === "169.254.169.254.nip.io") {
    return [{ address: "169.254.169.254" }];
  }
  if (lower === "private.nip.io") {
    return [{ address: "10.0.0.15" }];
  }
  return [{ address: "93.184.216.34" }];
};

const store = createBgAgentRegistryStore({
  database,
  credentialStore,
  encryptionKey,
  auditStore,
  allowLocalHostSubprocess: true,
  endpointOptions: {
    allowPrivateHosts: false,
    dnsLookup: dnsStub,
  },
});

const createdUserIds: string[] = [];
const createdBotIds: string[] = [];
const createdBgAgentIds: string[] = [];
const createdActionCardIds: string[] = [];

beforeAll(async () => {
  const migrationClient = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await applyMigrations(
      migrationClient,
      new URL("../drizzle", import.meta.url).pathname,
    );
  } finally {
    await migrationClient.end({ timeout: 5 });
  }
});

afterEach(async () => {
  auditLog.length = 0;

  for (const bgId of createdBgAgentIds.splice(0)) {
    await database.delete(pluginGrants).where(eq(pluginGrants.ref, bgId));
    await database
      .delete(backgroundAgents)
      .where(eq(backgroundAgents.id, bgId));
    await database.delete(credentials).where(eq(credentials.keyId, bgId));
  }
  for (const cardId of createdActionCardIds.splice(0)) {
    await database.delete(actionCards).where(eq(actionCards.id, cardId));
  }
  for (const botId of createdBotIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, botId));
    await database.delete(agents).where(eq(agents.id, botId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function seedUser(role: "user" | "admin" = "user") {
  const id = `u_bg_${randomUUID().slice(0, 8)}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Test User",
  });
  createdUserIds.push(id);
  return { id, email: `${id}@example.test`, role };
}

async function expectPgError(
  operation: () => Promise<unknown>,
  expectedPattern: RegExp,
) {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const detail = [
    caught instanceof Error ? caught.message : String(caught),
    caught && typeof caught === "object" && "cause" in caught
      ? String((caught as { cause?: unknown }).cause)
      : "",
    caught && typeof caught === "object" && "cause" in caught
      ? JSON.stringify((caught as { cause?: unknown }).cause)
      : "",
  ].join(" ");
  expect(detail).toMatch(expectedPattern);
}

async function seedBot(
  ownerUserId: string | null,
  options: {
    visibility?: "public" | "private";
    type?: "built_in" | "remote_mastra";
  } = {},
) {
  const id = `bot_bg_${randomUUID().slice(0, 8)}`;
  await database.insert(agents).values({
    id,
    name: "Coder Bot",
    type: options.type ?? "built_in",
    configuration: {},
  });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId,
    title: "Coder",
    roleDescription: "Writes and verifies code.",
    avatarSeed: id,
    visibility: options.visibility ?? "private",
  });
  createdBotIds.push(id);
  return id;
}

describe("0099_background_agents SQL migration & DB constraints", () => {
  test("migration uses zero ALTER TYPE / CREATE TYPE DDL and widens action_cards_source_kind_check", async () => {
    const sqlText = await readFile(
      new URL("../drizzle/0099_background_agents.sql", import.meta.url),
      "utf8",
    );
    expect(sqlText).not.toMatch(/ALTER\s+TYPE/i);
    expect(sqlText).not.toMatch(/CREATE\s+TYPE/i);

    const roster = await checkRoster(
      database,
      "action_cards_source_kind_check",
    );
    expect(roster).toContain("background_agent");

    const runStatuses = await checkRoster(database, "bg_runs_status_check");
    expect(runStatuses).toEqual([
      "budget_exceeded",
      "cancelled",
      "completed",
      "dispatching",
      "failed",
      "queued",
      "running",
      "timed_out",
      "waiting_input",
      "waiting_permission",
    ]);
  });

  test("DB CHECK bg_agents_consumer_oauth_private_check rejects consumer_oauth + public or NULL owner", async () => {
    const owner = await seedUser("admin");

    // 1. consumer_oauth + visibility = 'public' MUST fail at the Postgres layer
    await expectPgError(async () => {
      await database.insert(backgroundAgents).values({
        id: `bga_tos_1_${randomUUID().slice(0, 6)}`,
        ownerUserId: owner.id,
        visibility: "public",
        name: "Illegal Shared Claude",
        slug: `illegal-shared-${randomUUID().slice(0, 6)}`,
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
      });
    }, /bg_agents_consumer_oauth_private_check/);

    // 2. consumer_oauth + owner_user_id IS NULL MUST fail at the Postgres layer
    await expectPgError(async () => {
      await database.insert(backgroundAgents).values({
        id: `bga_tos_2_${randomUUID().slice(0, 6)}`,
        ownerUserId: null,
        visibility: "private",
        name: "Illegal Unowned Claude",
        slug: `illegal-unowned-${randomUUID().slice(0, 6)}`,
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
      });
    }, /bg_agents_consumer_oauth_private_check/);

    // 3. consumer_oauth + visibility = 'private' + non-null owner succeeds and defaults allow_proactive_notify=TRUE
    const okId = `bga_tos_ok_${randomUUID().slice(0, 6)}`;
    createdBgAgentIds.push(okId);
    const [inserted] = await database
      .insert(backgroundAgents)
      .values({
        id: okId,
        ownerUserId: owner.id,
        visibility: "private",
        name: "Personal Antigravity",
        slug: `personal-agy-${randomUUID().slice(0, 6)}`,
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
        capabilities: { streaming: true, gitWorktree: true },
      })
      .returning();

    expect(inserted?.allowProactiveNotify).toBe(true);

    // Verify single-serialized JSONB (never double-encoded as a JSON string!)
    const typeofRows = await database.execute(sql`
      SELECT jsonb_typeof(capabilities) AS cap_type, capabilities->>'streaming' AS streaming
      FROM background_agents
      WHERE id = ${okId}
    `);
    expect(typeofRows[0]?.cap_type).toBe("object");
    expect(typeofRows[0]?.streaming).toBe("true");
  });

  test("all 5 tables (sessions, runs, messages dedup/CAS, host_commands) and action_cards work cleanly", async () => {
    const owner = await seedUser("user");
    const botId = await seedBot(owner.id);
    const bgId = `bga_tbl_${randomUUID().slice(0, 6)}`;
    createdBgAgentIds.push(bgId);

    await database.insert(backgroundAgents).values({
      id: bgId,
      ownerUserId: owner.id,
      visibility: "private",
      name: "Hermes Prod",
      slug: `hermes-${randomUUID().slice(0, 6)}`,
      driver: "hermes_gateway",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: "https://hermes.example.com:8642",
    });

    const cardId = `ac_bg_${randomUUID().slice(0, 6)}`;
    createdActionCardIds.push(cardId);
    await database.insert(actionCards).values({
      id: cardId,
      ownerUserId: owner.id,
      botId,
      sourceKind: "background_agent",
      sourceRef: `bg-session:${bgId}`,
      ref: "BGA-001",
      status: "needs_you",
      stopReason: "decision",
      kind: "choice",
      headline: "Approve deploy command",
      summary: "Hermes requested permission.",
      rows: [],
      ctaLabel: "Approve",
    });

    const sessionId = `bgs_${randomUUID().slice(0, 8)}`;
    await database.insert(backgroundAgentSessions).values({
      id: sessionId,
      backgroundAgentId: bgId,
      ownerUserId: owner.id,
      botId,
      originThreadId: `thr_${sessionId}`,
      title: "Refactor auth",
      status: "running",
      worktreeBranch: "supabots/hermes/abc123",
      actionCardId: cardId,
    });

    const runId = `bgr_${randomUUID().slice(0, 8)}`;
    const future = new Date(Date.now() + 3_600_000);
    await database.insert(backgroundAgentRuns).values({
      id: runId,
      sessionId,
      backgroundAgentId: bgId,
      ownerUserId: owner.id,
      botId,
      runNumber: 1,
      idempotencyKey: `idem_${runId}`,
      status: "running",
      inputEnvelope: { prompt: "Fix OAuth" },
      callbackNonceHash: "sha256-nonce-hash",
      callbackExpiresAt: future,
      timeoutAt: future,
    });

    // Dedup unique index on (session_id, external_event_id)
    const msgId = `bgm_${randomUUID().slice(0, 8)}`;
    await database.insert(backgroundAgentMessages).values({
      id: msgId,
      sessionId,
      runId,
      direction: "agent_to_bot",
      kind: "question",
      externalEventId: "evt_001",
      inlineWaitExpiresAt: new Date(Date.now() + 90_000),
      contentText: "Should I bump schema version?",
    });
    await expectPgError(async () => {
      await database.insert(backgroundAgentMessages).values({
        id: `bgm_dup_${randomUUID().slice(0, 6)}`,
        sessionId,
        runId,
        direction: "agent_to_bot",
        kind: "question",
        externalEventId: "evt_001",
        contentText: "Duplicate delivery",
      });
    }, /bg_messages_dedup_uniq/);

    // Durable Desktop/host command outbox
    const cmdId = `bgh_${randomUUID().slice(0, 8)}`;
    await database.insert(backgroundAgentHostCommands).values({
      id: cmdId,
      hostId: "host_mac_1",
      ownerUserId: owner.id,
      backgroundAgentId: bgId,
      sessionId,
      runId,
      commandKind: "start_run",
      priority: 10,
      payload: { prompt: "Fix OAuth" },
    });

    const [cmd] = await database
      .select()
      .from(backgroundAgentHostCommands)
      .where(eq(backgroundAgentHostCommands.id, cmdId));
    expect(cmd?.status).toBe("pending");
    expect(cmd?.commandKind).toBe("start_run");

    // Live channels/working.ts query returns active session for owner and hides it from other users
    const bgWork = await backgroundAgentWorkIn(database, [
      { id: "ch_1", threadId: `thr_${sessionId}`, userId: owner.id },
      { id: "ch_other", threadId: `thr_${sessionId}`, userId: "other_user" },
    ]);
    expect(bgWork.get("ch_1")).toHaveLength(1);
    expect(bgWork.get("ch_1")?.[0]).toMatchObject({
      kind: "background_agent",
      key: sessionId,
      agentId: bgId,
      agentName: "Hermes Prod",
      driver: "hermes_gateway",
      title: "Refactor auth",
      status: "running",
      branch: "supabots/hermes/abc123",
    });
    expect(bgWork.get("ch_other")).toBeUndefined();

    const combined = await workIn(database, [
      { id: "ch_1", threadId: `thr_${sessionId}`, userId: owner.id },
    ]);
    expect(
      combined.get("ch_1")?.some((item) => item.kind === "background_agent"),
    ).toBe(true);
  });
});

describe("BgAgentRegistryStore CRUD, Vault 3-credential atomic revoke, ToS, SSRF & Bot grants", () => {
  test("creates with 3 Vault credentials, rotates tokens, manages Bot grants, and atomically revokes all 3 credentials on DELETE", async () => {
    const owner = await seedUser("user");
    const botA = await seedBot(owner.id);
    const botB = await seedBot(owner.id);

    const created = await store.create(owner, {
      name: "OpenClaw Prod",
      slug: `openclaw-${randomUUID().slice(0, 6)}`,
      manifestId: "openclaw",
      driver: "openclaw_gateway",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: "wss://openclaw.example.com:18789/ws",
      remoteConfig: { profile: "work.prod_1", transportMode: "ws" },
      outboundSecret: "sk-outbound-secret-value",
      webhookSecret: "whsec_initial_webhook_secret",
      deviceKey: "ed25519-private-key-material",
      issueCallbackToken: true,
      grantBotIds: [botA],
    });
    createdBgAgentIds.push(created.agent.id);

    // One-time callbackToken returned on create; DTO leaks ZERO raw secrets!
    expect(created.callbackToken?.startsWith("obot_bga_")).toBe(true);
    expect(created.agent.hasOutboundCredential).toBe(true);
    expect(created.agent.hasWebhookSecret).toBe(true);
    expect(created.agent.hasDeviceCredential).toBe(true);
    expect(created.agent.hasCallbackToken).toBe(true);
    expect(created.agent.allowProactiveNotify).toBe(true);

    const serializedDto = JSON.stringify(created.agent);
    expect(serializedDto).not.toContain("sk-outbound-secret-value");
    expect(serializedDto).not.toContain("whsec_initial_webhook_secret");
    expect(serializedDto).not.toContain("ed25519-private-key-material");
    expect(serializedDto).not.toContain(created.callbackToken!);

    // Verify all 3 Vault rows exist under kind='agent' with distinct providers and decrypt cleanly
    const storedCreds = await database
      .select()
      .from(credentials)
      .where(eq(credentials.keyId, created.agent.id));
    expect(storedCreds).toHaveLength(3);
    expect(storedCreds.every((c) => c.kind === "agent")).toBe(true);
    expect(storedCreds.map((c) => c.provider).sort()).toEqual([
      BG_AGENT_CREDENTIAL_PROVIDERS.device_key,
      BG_AGENT_CREDENTIAL_PROVIDERS.outbound,
      BG_AGENT_CREDENTIAL_PROVIDERS.webhook,
    ]);

    const outboundRow = storedCreds.find(
      (c) => c.provider === BG_AGENT_CREDENTIAL_PROVIDERS.outbound,
    )!;
    expect(
      await decryptCredentialForUse(
        encryptionKey,
        credentialStore,
        outboundRow.id,
      ),
    ).toBe("sk-outbound-secret-value");

    // Bot grants via plugin_grants(kind='background_agent')
    expect(
      await store.listGrantsForAgent(owner, created.agent.id),
    ).toHaveLength(1);
    await store.grantBot(owner, created.agent.id, botB);
    expect((await store.getGrant(owner, created.agent.id, botB)).granted).toBe(
      true,
    );
    const botBGrants = await store.listGrantsForBot(owner, botB);
    expect(botBGrants.map((a) => a.id)).toEqual([created.agent.id]);

    // Rotate callback token
    const rotated = await store.rotateCallbackToken(owner, created.agent.id);
    expect(rotated.callbackToken.startsWith("obot_bga_")).toBe(true);
    expect(rotated.callbackToken).not.toBe(created.callbackToken);

    // Seed an active session & run to verify DELETE cancels them and revokes callback_nonce_hash
    const sessionId = `bgs_del_${randomUUID().slice(0, 8)}`;
    await database.insert(backgroundAgentSessions).values({
      id: sessionId,
      backgroundAgentId: created.agent.id,
      ownerUserId: owner.id,
      botId: botA,
      originThreadId: `thr_${sessionId}`,
      title: "Active run before delete",
      status: "running",
    });
    const runId = `bgr_del_${randomUUID().slice(0, 8)}`;
    const future = new Date(Date.now() + 3_600_000);
    await database.insert(backgroundAgentRuns).values({
      id: runId,
      sessionId,
      backgroundAgentId: created.agent.id,
      ownerUserId: owner.id,
      botId: botA,
      runNumber: 1,
      idempotencyKey: `idem_${runId}`,
      status: "running",
      inputEnvelope: { prompt: "Running" },
      callbackNonceHash: "live-nonce-hash",
      callbackExpiresAt: future,
      timeoutAt: future,
    });

    // Atomic DELETE: revokes ALL 3 Vault creds, clears hashes, cancels active run/session, deletes grants
    const deleted = await store.delete(owner, created.agent.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.revokedCredentialIds).toHaveLength(3);

    const afterCreds = await database
      .select()
      .from(credentials)
      .where(
        inArray(
          credentials.id,
          storedCreds.map((c) => c.id),
        ),
      );
    expect(afterCreds.every((c) => c.revokedAt !== null)).toBe(true);

    const [runAfter] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(eq(backgroundAgentRuns.id, runId));
    expect(runAfter?.status).toBe("cancelled");
    expect(runAfter?.callbackNonceHash).toBeNull();

    const [sessionAfter] = await database
      .select()
      .from(backgroundAgentSessions)
      .where(eq(backgroundAgentSessions.id, sessionId));
    expect(sessionAfter?.status).toBe("cancelled");

    const remainingGrants = await database
      .select()
      .from(pluginGrants)
      .where(eq(pluginGrants.ref, created.agent.id));
    expect(remainingGrants).toHaveLength(0);
    expect(BG_AGENT_PLUGIN_GRANT_KIND).toBe("background_agent");
  });

  test("enforces ToS 422, SSRF DNS 422, slug regex, Hermes profile regex, and banned envAllowlist", async () => {
    const admin = await seedUser("admin");

    await expect(
      store.create(admin, {
        name: "Public Consumer Claude",
        slug: `pub-claude-${randomUUID().slice(0, 6)}`,
        visibility: "public",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
      }),
    ).rejects.toThrow(BgAgentTosViolationError);
    expect(auditLog.some((e) => e.eventType === "bg_agent.tos_refused")).toBe(
      true,
    );

    await expect(
      store.create(admin, {
        name: "SSRF Metadata Agent",
        slug: `ssrf-${randomUUID().slice(0, 6)}`,
        driver: "hermes_gateway",
        executionLocality: "remote_http",
        authMode: "service_token",
        endpointUrl: "http://169.254.169.254.nip.io:8642",
      }),
    ).rejects.toThrow(BgAgentEndpointError);
    expect(auditLog.some((e) => e.eventType === "bg_agent.dial_refused")).toBe(
      true,
    );

    await expect(
      store.create(admin, {
        name: "Bad Slug",
        slug: "Bad_Slug!",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "api_key",
      }),
    ).rejects.toThrow(BgAgentValidationError);

    await expect(
      store.create(admin, {
        name: "Bad Hermes Profile",
        slug: `bad-prof-${randomUUID().slice(0, 6)}`,
        driver: "hermes_gateway",
        executionLocality: "remote_http",
        authMode: "service_token",
        endpointUrl: "https://hermes.example.com:8642",
        remoteConfig: { profile: "../etc/passwd" },
      }),
    ).rejects.toThrow(BgAgentValidationError);

    await expect(
      store.create(admin, {
        name: "Banned Env Var",
        slug: `bad-env-${randomUUID().slice(0, 6)}`,
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "api_key",
        commandConfig: { envAllowlist: ["PATH", "DATABASE_URL"] },
      }),
    ).rejects.toThrow(BgAgentValidationError);
  });

  test("prevents cross-user Bot grant IDOR on public agents, blocks consumer_oauth pooling via public/other-owner Bots, and rejects non-built-in Bots", async () => {
    const admin = await seedUser("admin");
    const userA = await seedUser("user");
    const userB = await seedUser("user");

    const botA = await seedBot(userA.id, { visibility: "private" });
    const botB = await seedBot(userB.id, { visibility: "private" });
    const publicBot = await seedBot(admin.id, { visibility: "public" });
    const legacyBot = await seedBot(userA.id, {
      visibility: "private",
      type: "remote_mastra",
    });

    // Public Background Agent granted by userA to botA
    const pubAgent = await store.create(admin, {
      name: "Shared Hermes",
      slug: `shared-hermes-${randomUUID().slice(0, 6)}`,
      visibility: "public",
      driver: "hermes_gateway",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: "https://hermes.example.com:8642",
    });
    createdBgAgentIds.push(pubAgent.agent.id);

    await store.grantBot(userA, pubAgent.agent.id, botA);

    // IDOR check: userB must NOT see userA's botA grant on the public agent
    expect(await store.listGrantsForAgent(userB, pubAgent.agent.id)).toEqual(
      [],
    );
    expect(
      (await store.listGrantsForAgent(userA, pubAgent.agent.id)).map(
        (g) => g.botId,
      ),
    ).toEqual([botA]);
    // Admin sees all grants
    expect(
      (await store.listGrantsForAgent(admin, pubAgent.agent.id)).map(
        (g) => g.botId,
      ),
    ).toEqual([botA]);
    // userB probing getGrant for userA's botA -> 403 Forbidden
    await expect(
      store.getGrant(userB, pubAgent.agent.id, botA),
    ).rejects.toThrow(BgAgentForbiddenError);

    // Legacy non-built-in Bot rejected with 404 Not Found
    await expect(
      store.grantBot(userA, pubAgent.agent.id, legacyBot),
    ).rejects.toThrow(BgAgentNotFoundError);

    // Consumer OAuth agent cannot attach to a public Bot or another user's Bot
    await expect(
      store.create(admin, {
        name: "Admin Consumer OAuth on Public Bot",
        slug: `oauth-pub-bot-${randomUUID().slice(0, 6)}`,
        visibility: "private",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
        defaultBotId: publicBot,
      }),
    ).rejects.toThrow(BgAgentTosViolationError);

    const personalOAuth = await store.create(admin, {
      name: "Admin Personal OAuth",
      slug: `admin-oauth-${randomUUID().slice(0, 6)}`,
      visibility: "private",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
    });
    createdBgAgentIds.push(personalOAuth.agent.id);

    await expect(
      store.grantBot(admin, personalOAuth.agent.id, publicBot),
    ).rejects.toThrow(BgAgentTosViolationError);
    await expect(
      store.grantBot(admin, personalOAuth.agent.id, botB),
    ).rejects.toThrow(BgAgentTosViolationError);
    await expect(
      store.replaceGrantsForBot(admin, publicBot, [personalOAuth.agent.id]),
    ).rejects.toThrow(BgAgentTosViolationError);

    // Transitioning an agent already attached to a public Bot into consumer_oauth is also refused!
    const apiKeyAgent = await store.create(admin, {
      name: "Upgradeable Claude",
      slug: `upgrade-claude-${randomUUID().slice(0, 6)}`,
      visibility: "private",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "api_key",
      grantBotIds: [publicBot],
    });
    createdBgAgentIds.push(apiKeyAgent.agent.id);

    await expect(
      store.update(admin, apiKeyAgent.agent.id, { authMode: "consumer_oauth" }),
    ).rejects.toThrow(BgAgentTosViolationError);
  });
});

describe("Background Agents HTTP CRUD, Grants & /registry/import URL pinning routes", () => {
  function buildApp(
    options: {
      enabled?: boolean;
      allowPrivateHosts?: boolean;
      dnsLookup?: DnsLookup;
      fetchImpl?: typeof fetch;
    } = {},
  ) {
    const app = new Hono<{ Variables: AppVariables }>();
    const requireUser: Parameters<
      typeof createBackgroundAgentRoutes
    >[0]["requireUser"] = async (c, next) => {
      const id = c.req.header("x-test-user");
      const role = (c.req.header("x-test-role") ?? "user") as "user" | "admin";
      if (!id) return c.json({ error: "Unauthorized" }, 401);
      c.set("actor", { id, email: `${id}@example.test`, role });
      await next();
    };

    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        requireUser,
        store,
        enabled: options.enabled ?? true,
        registryFetchOptions: {
          allowPrivateHosts: options.allowPrivateHosts ?? false,
          dnsLookup: options.dnsLookup ?? dnsStub,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        },
      }),
    );
    app.route(
      "/api/bots",
      createBotBackgroundAgentRoutes({
        requireUser,
        store,
        enabled: options.enabled ?? true,
      }),
    );
    // Sibling /api/bots/* route mounted AFTER createBotBackgroundAgentRoutes (like createBotLifecycleRoutes in app.ts)
    app.post("/api/bots/:botId/pause", (c) =>
      c.json({ paused: true, botId: c.req.param("botId") }),
    );
    return app;
  }

  test("returns 404 with Cache-Control: no-store when feature flag is disabled and never shadows sibling /api/bots/* routes", async () => {
    const user = await seedUser("user");
    const app = buildApp({ enabled: false });
    const res = await app.request("http://localhost/api/background-agents", {
      headers: { "x-test-user": user.id },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const botBgRes = await app.request(
      "http://localhost/api/bots/bot_1/background-agents",
      { headers: { "x-test-user": user.id } },
    );
    expect(botBgRes.status).toBe(404);

    // Sibling /api/bots/:botId/pause mounted AFTER createBotBackgroundAgentRoutes MUST still succeed!
    const siblingRes = await app.request(
      "http://localhost/api/bots/bot_1/pause",
      { method: "POST" },
    );
    expect(siblingRes.status).toBe(200);
    expect(await siblingRes.json()).toEqual({ paused: true, botId: "bot_1" });
  });

  test("pins non-admin /registry/import URL fetches strictly to official ACP CDN while permitting raw JSON paste", async () => {
    const user = await seedUser("user");
    const admin = await seedUser("admin");

    let fetchCalls = 0;
    const fakeUpstreamAcp = {
      id: "upstream-acp-agent",
      name: "Upstream ACP Agent",
      version: "2.0.0",
      description: "Fetched from the official ACP Registry CDN.",
      distribution: {
        npx: { package: "@example/upstream-acp@2.0.0" },
      },
    };
    const app = buildApp({
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify(fakeUpstreamAcp), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });

    // 1. Non-admin arbitrary URL -> 403 without even fetching
    const blockedRes = await app.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({ url: "https://evil.example.com/agent.json" }),
      },
    );
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.headers.get("cache-control")).toBe("no-store");
    expect(fetchCalls).toBe(0);

    // 2. Non-admin path traversal on official CDN -> 403 without fetching
    const traversalRes = await app.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          url: "https://cdn.agentclientprotocol.com/registry/v1/../../secret.json",
        }),
      },
    );
    expect(traversalRes.status).toBe(403);
    expect(fetchCalls).toBe(0);

    // 3. Non-admin official pinned CDN URL -> 200 adapted manifest
    const pinnedRes = await app.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          url: "https://cdn.agentclientprotocol.com/registry/v1/latest/agent.json",
        }),
      },
    );
    expect(pinnedRes.status).toBe(200);
    expect(fetchCalls).toBe(1);
    const pinnedJson = (await pinnedRes.json()) as {
      valid: boolean;
      adaptedFromAcp: boolean;
      manifest: { id: string };
    };
    expect(pinnedJson.valid).toBe(true);
    expect(pinnedJson.adaptedFromAcp).toBe(true);
    expect(pinnedJson.manifest.id).toBe("upstream-acp-agent");

    // 4. Non-admin raw JSON paste -> 200
    const pasteRes = await app.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({ manifest: fakeUpstreamAcp }),
      },
    );
    expect(pasteRes.status).toBe(200);

    // 5. Admin SSRF URL (`169.254.169.254.nip.io`) -> 422 refused by DNS-hardened createAgentFetch
    const adminSsrf = await app.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": admin.id,
          "x-test-role": "admin",
        },
        body: JSON.stringify({
          url: "http://169.254.169.254.nip.io/agent.json",
        }),
      },
    );
    expect(adminSsrf.status).toBe(422);
    expect(fetchCalls).toBe(1);

    // 6. Non-admin redirect off official ACP CDN -> 403 refused without dialling redirect target
    const redirectDials: string[] = [];
    const redirectApp = buildApp({
      fetchImpl: (async (url: string) => {
        redirectDials.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil.example.com/steal.json" },
        });
      }) as unknown as typeof fetch,
    });
    const escapedRes = await redirectApp.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          url: "https://cdn.agentclientprotocol.com/registry/v1/latest/agent.json",
        }),
      },
    );
    expect(escapedRes.status).toBe(403);
    expect(redirectDials).toEqual([
      "https://cdn.agentclientprotocol.com/registry/v1/latest/agent.json",
    ]);

    // 7. Non-admin pinned import NEVER inherits allowPrivateHosts=true
    const privateCdnApp = buildApp({
      allowPrivateHosts: true,
      dnsLookup: async () => [{ address: "10.0.0.5" }],
      fetchImpl: (async () => new Response("nope")) as unknown as typeof fetch,
    });
    const privateCdnRes = await privateCdnApp.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          url: "https://cdn.agentclientprotocol.com/registry/v1/latest/agent.json",
        }),
      },
    );
    expect(privateCdnRes.status).toBe(422);

    // 8. Oversized streamed registry response (>256 KiB) -> 413 capped before full buffering
    const bigApp = buildApp({
      fetchImpl: (async () =>
        new Response("x".repeat(300 * 1024), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const bigRes = await bigApp.request(
      "http://localhost/api/background-agents/registry/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          url: "https://cdn.agentclientprotocol.com/registry/v1/latest/agent.json",
        }),
      },
    );
    expect(bigRes.status).toBe(413);
  });

  test("full HTTP CRUD lifecycle, admin guard on public agents, rotate-callback-token, and Bot grants", async () => {
    const user = await seedUser("user");
    const admin = await seedUser("admin");
    const botId = await seedBot(user.id);
    const app = buildApp();

    // GET /registry returns all 11 built-in manifests
    const regRes = await app.request(
      "http://localhost/api/background-agents/registry",
      { headers: { "x-test-user": user.id } },
    );
    expect(regRes.status).toBe(200);
    expect(regRes.headers.get("cache-control")).toBe("no-store");
    const regJson = (await regRes.json()) as { count: number };
    expect(regJson.count).toBe(11);

    // Non-admin attempting visibility: "public" -> 403
    const forbiddenPublic = await app.request(
      "http://localhost/api/background-agents",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
          "x-test-role": "user",
        },
        body: JSON.stringify({
          name: "Public Worker",
          slug: `pub-${randomUUID().slice(0, 6)}`,
          visibility: "public",
          driver: "hermes_gateway",
          executionLocality: "remote_http",
          authMode: "service_token",
          endpointUrl: "https://hermes.example.com:8642",
        }),
      },
    );
    expect(forbiddenPublic.status).toBe(403);

    // Admin attempting public + consumer_oauth -> 422 ToS violation
    const tosBlocked = await app.request(
      "http://localhost/api/background-agents",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": admin.id,
          "x-test-role": "admin",
        },
        body: JSON.stringify({
          name: "Shared Claude OAuth",
          slug: `shared-oauth-${randomUUID().slice(0, 6)}`,
          visibility: "public",
          driver: "acp_stdio",
          executionLocality: "local_host",
          authMode: "consumer_oauth",
        }),
      },
    );
    expect(tosBlocked.status).toBe(422);

    // User creates private agent with secret
    const createRes = await app.request(
      "http://localhost/api/background-agents",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user": user.id,
        },
        body: JSON.stringify({
          name: "My Hermes",
          slug: `my-hermes-${randomUUID().slice(0, 6)}`,
          driver: "hermes_gateway",
          executionLocality: "remote_http",
          authMode: "service_token",
          endpointUrl: "https://hermes.example.com:8642",
          outboundSecret: "super-secret-hermes-key",
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const createdText = await createRes.text();
    expect(createdText).not.toContain("super-secret-hermes-key");
    const createdBody = JSON.parse(createdText) as {
      agent: { id: string; slug: string };
    };
    const agentId = createdBody.agent.id;
    createdBgAgentIds.push(agentId);

    // Duplicate slug for same owner -> 409 Conflict (verifies Bun SQL errno '23505' handling!)
    const dupRes = await app.request("http://localhost/api/background-agents", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-user": user.id,
      },
      body: JSON.stringify({
        name: "My Hermes Dup",
        slug: createdBody.agent.slug,
        driver: "hermes_gateway",
        executionLocality: "remote_http",
        authMode: "service_token",
        endpointUrl: "https://hermes.example.com:8642",
      }),
    });
    expect(dupRes.status).toBe(409);

    // Rotate callback token
    const rotRes = await app.request(
      `http://localhost/api/background-agents/${agentId}/rotate-callback-token`,
      {
        method: "POST",
        headers: { "x-test-user": user.id },
      },
    );
    expect(rotRes.status).toBe(200);
    const rotJson = (await rotRes.json()) as { callbackToken: string };
    expect(rotJson.callbackToken.startsWith("obot_bga_")).toBe(true);

    // Grant via PUT /:id/grants/:botId and list via BOTH /api/background-agents/bots/:botId/grants AND /api/bots/:botId/background-agents
    const grantRes = await app.request(
      `http://localhost/api/background-agents/${agentId}/grants/${botId}`,
      { method: "PUT", headers: { "x-test-user": user.id } },
    );
    expect(grantRes.status).toBe(200);

    const botGrantsRes = await app.request(
      `http://localhost/api/bots/${botId}/background-agents`,
      { headers: { "x-test-user": user.id } },
    );
    expect(botGrantsRes.status).toBe(200);
    const botGrantsJson = (await botGrantsRes.json()) as {
      agents: Array<{ id: string }>;
    };
    expect(botGrantsJson.agents.map((a) => a.id)).toEqual([agentId]);

    // Revoke grant via DELETE /:id/grants/:botId
    const revokeRes = await app.request(
      `http://localhost/api/background-agents/${agentId}/grants/${botId}`,
      { method: "DELETE", headers: { "x-test-user": user.id } },
    );
    expect(revokeRes.status).toBe(200);

    // DELETE agent
    const delRes = await app.request(
      `http://localhost/api/background-agents/${agentId}`,
      { method: "DELETE", headers: { "x-test-user": user.id } },
    );
    expect(delRes.status).toBe(200);

    // GET after delete -> 404
    const getAfter = await app.request(
      `http://localhost/api/background-agents/${agentId}`,
      { headers: { "x-test-user": user.id } },
    );
    expect(getAfter.status).toBe(404);
  });
});
