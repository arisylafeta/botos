import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createInMemoryActionCardStore } from "../src/action-cards";
import { GATED_ROUTES } from "../src/admin/gate";
import {
  BG_RUN_LABEL,
  backgroundRunAssertionTtlMs,
  looksLikeBackgroundCallbackToken,
  MAX_BG_RUN_TTL_MS,
  mintBackgroundCallbackToken,
  mintBackgroundRunAssertion,
  mintRunAssertion,
  readBackgroundRunAssertion,
  readInitiator,
  readOrigin,
  readRunAssertion,
} from "../src/agents/callback-token";
import { delegatedWork } from "../src/agents/handoff-tool";
import { isUnattended, runModeOf } from "../src/agents/run-mode";
import {
  personQuestionSchema,
  questionContinuesInConversation,
} from "../src/approvals/questions";
import {
  auditInitiatorKinds,
  handoffInitiator,
  PERSON_INITIATOR,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { sign } from "../src/auth/signed-value";
import {
  isPinnedOfficialAcpRegistryUrl,
  parseBackgroundAgentsEnabled,
} from "../src/background-agents";
import { admits, steeringOf } from "../src/plugins/shared-use";

const KEY = "slice1-test-signing-key-32-bytes-minimum";

describe("§5.1 prerequisite security and compile switches", () => {
  test("shared-use treats background_agent (and handoffs from it) as outside input", async () => {
    const bgInit = {
      kind: "background_agent" as const,
      id: "bga_claude_1",
      sessionId: "bgs_1",
      origin: PERSON_INITIATOR,
    };

    const direct = await steeringOf(bgInit, async () => []);
    expect(direct).toEqual({ kind: "actor", outside: true });

    // A handoff initiated during a background-agent-woken turn MUST NOT launder back to person!
    const hop = handoffInitiator("bot_coder", bgInit);
    expect(hop).toEqual({
      kind: "handoff",
      id: "bot_coder",
      origin: bgInit,
    });
    const viaHop = await steeringOf(hop, async () => []);
    expect(viaHop).toEqual({ kind: "actor", outside: true });

    // Even the owner cannot spend a shared team account under outside input without explicit approval.
    expect(
      admits(
        { audience: "team", outsideInput: false, members: [] },
        "u_owner",
        { actorId: "u_owner", isAdmin: false, groups: [] },
        { outside: true },
      ),
    ).toBe(false);
  });

  test("runModeOf maps background_agent (and handoffs from it) to unattended 'routine'", () => {
    expect(
      runModeOf({ kind: "background_agent", id: "bga_1", sessionId: "bgs_1" }),
    ).toBe("routine");
    expect(
      isUnattended(runModeOf({ kind: "background_agent", id: "bga_1" })),
    ).toBe(true);
    expect(
      runModeOf({
        kind: "handoff",
        id: "bot_a",
        origin: { kind: "background_agent", id: "bga_1" },
      }),
    ).toBe("routine");
    expect(auditInitiatorKinds).toContain("background_agent");
  });

  test("approvals/questions accepts background_agent initiator and escalates unattended", () => {
    const parsed = personQuestionSchema.parse({
      actorId: "u_1",
      botId: "bot_1",
      threadId: "thr_1",
      runId: "run_1",
      question: "Approve migration?",
      mode: "completed_question",
      initiator: {
        kind: "background_agent",
        id: "bga_1",
        sessionId: "bgs_1",
      },
    });
    expect(parsed.initiator).toEqual({
      kind: "background_agent",
      id: "bga_1",
      sessionId: "bgs_1",
    });
    expect(questionContinuesInConversation(parsed)).toBe(false);
  });

  test("callback-token preserves background_agent initiator and signs 24h domain-separated assertions", () => {
    const bgInit = {
      kind: "background_agent" as const,
      id: "bga_1",
      sessionId: "bgs_9",
      origin: { kind: "person" as const },
    };

    // Never downgraded to PERSON_INITIATOR!
    expect(readInitiator(bgInit)).toEqual(bgInit);
    expect(readOrigin(bgInit)).toEqual(bgInit);

    const runToken = mintRunAssertion(
      {
        botId: "bot_1",
        actorId: "u_1",
        runId: "r_1",
        initiator: { kind: "handoff", id: "bot_0", origin: bgInit },
      },
      KEY,
      1_000,
    );
    const decodedRun = readRunAssertion(runToken, KEY, 2_000);
    expect(decodedRun?.initiator).toEqual({
      kind: "handoff",
      id: "bot_0",
      origin: bgInit,
    });

    // Domain-separated background run assertion (`openbot:bg-agent-run`) up to 24h.
    expect(backgroundRunAssertionTtlMs(3_600_000)).toBe(3_660_000);
    expect(backgroundRunAssertionTtlMs(48 * 60 * 60 * 1000)).toBe(
      MAX_BG_RUN_TTL_MS,
    );

    const now = 1_700_000_000_000;
    const bgSigned = mintBackgroundRunAssertion(
      {
        backgroundAgentId: "bga_1",
        sessionId: "bgs_9",
        runId: "bgr_1",
        botId: "bot_1",
        actorId: "u_1",
        threadId: "thr_1",
        depth: 2,
        initiator: bgInit,
      },
      KEY,
      12 * 60 * 60 * 1000, // 12 hours — far longer than 10-min RUN_TTL_MS
      now,
    );

    // Must NOT verify under the regular `openbot:agent-run` domain!
    expect(readRunAssertion(bgSigned, KEY, now + 1_000)).toBeNull();
    // Regular assertion must NOT verify under `openbot:bg-agent-run`!
    expect(readBackgroundRunAssertion(runToken, KEY, 2_000)).toBeNull();

    // Still valid 11 hours later; expired 12h + 1ms later.
    const valid = readBackgroundRunAssertion(
      bgSigned,
      KEY,
      now + 11 * 60 * 60 * 1000,
    );
    expect(valid).toEqual({
      backgroundAgentId: "bga_1",
      sessionId: "bgs_9",
      runId: "bgr_1",
      botId: "bot_1",
      actorId: "u_1",
      threadId: "thr_1",
      depth: 2,
      initiator: bgInit,
    });
    expect(
      readBackgroundRunAssertion(bgSigned, KEY, now + 12 * 60 * 60 * 1000 + 1),
    ).toBeNull();

    // Clamps requested TTL > 24h down to 24h hard cap.
    const capped = mintBackgroundRunAssertion(
      {
        backgroundAgentId: "bga_1",
        sessionId: "bgs_9",
        runId: "bgr_2",
        botId: "bot_1",
        actorId: "u_1",
      },
      KEY,
      72 * 60 * 60 * 1000,
      now,
    );
    expect(
      readBackgroundRunAssertion(capped, KEY, now + MAX_BG_RUN_TTL_MS - 1),
    ).not.toBeNull();
    expect(
      readBackgroundRunAssertion(capped, KEY, now + MAX_BG_RUN_TTL_MS + 1),
    ).toBeNull();

    // mintBackgroundRunAssertion refuses non-background_agent initiators at mint time
    expect(() =>
      mintBackgroundRunAssertion(
        {
          backgroundAgentId: "bga_1",
          sessionId: "bgs_9",
          runId: "bgr_bad",
          botId: "bot_1",
          actorId: "u_1",
          initiator: { kind: "person" },
        },
        KEY,
        60_000,
        now,
      ),
    ).toThrow(/background_agent/);

    // readBackgroundRunAssertion fails closed (null) on signed assertions with person/malformed/non-bg initiators
    const signRawBg = (initiator: unknown) => {
      const encoded = Buffer.from(
        JSON.stringify({
          backgroundAgentId: "bga_1",
          sessionId: "bgs_9",
          runId: "bgr_forged",
          botId: "bot_1",
          actorId: "u_1",
          initiator,
          exp: now + 60_000,
        }),
      ).toString("base64url");
      return sign(encoded, KEY, BG_RUN_LABEL);
    };
    expect(
      readBackgroundRunAssertion(signRawBg({ kind: "person" }), KEY, now + 1),
    ).toBeNull();
    expect(
      readBackgroundRunAssertion(
        signRawBg({ kind: "background_agent", id: "" }),
        KEY,
        now + 1,
      ),
    ).toBeNull();
    expect(
      readBackgroundRunAssertion(
        signRawBg({ kind: "routine", id: "r_1" }),
        KEY,
        now + 1,
      ),
    ).toBeNull();

    const staticToken = mintBackgroundCallbackToken();
    expect(staticToken.startsWith("obot_bga_")).toBe(true);
    expect(looksLikeBackgroundCallbackToken(staticToken)).toBe(true);
    expect(
      looksLikeBackgroundCallbackToken("obot_agt_fake12345678901234567890"),
    ).toBe(false);
  });

  test("handoff-tool delegatedWork validates background_agent rootInitiator", () => {
    const valid = delegatedWork.safeParse({
      fromBotId: "bot_a",
      toBotId: "bot_b",
      actorId: "u_1",
      threadId: "thr_1",
      runId: "run_1",
      depth: 1,
      task: "Review PR diff",
      initiator: {
        kind: "handoff",
        id: "bot_a",
        origin: {
          kind: "background_agent",
          id: "bga_1",
          sessionId: "bgs_1",
          origin: { kind: "person" },
        },
      },
    });
    expect(valid.success).toBe(true);
  });

  test("action-cards store assigns BGA prefix and reopens background_agent cards by kind", async () => {
    const store = createInMemoryActionCardStore();
    const { card: permCard } = await store.upsertCard({
      ownerUserId: "u_1",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-perm:bgs_1:req_1",
      status: "needs_you",
      stopReason: "decision",
      kind: "choice",
      headline: "Approve git push",
      summary: "Claude Code wants to push branch.",
      rows: [],
      preview: {
        type: "choices",
        options: [
          { id: "allow", title: "Allow once", meta: "git push" },
          { id: "deny", title: "Deny", meta: "cancel" },
        ],
      },
      ctaLabel: "Confirm",
    });
    expect(permCard.ref).toBe("BGA-001");

    await store.resolveCard("u_1", permCard.id, {
      outcome: "approved",
      choiceId: "allow",
    });
    const reopenedPerm = await store.resolveCard("u_1", permCard.id, {
      outcome: "undo",
    });
    expect(reopenedPerm.status).toBe("needs_you");
    expect(reopenedPerm.stopReason).toBe("decision");

    const { card: artifactCard } = await store.upsertCard({
      ownerUserId: "u_1",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-session:bgs_1",
      status: "ready",
      stopReason: "review",
      kind: "artifact",
      headline: "PR diff ready",
      summary: "4 files changed, tests passing.",
      rows: [],
      ctaLabel: "Accept",
    });
    expect(artifactCard.ref).toBe("BGA-002");

    await store.resolveCard("u_1", artifactCard.id, { outcome: "approved" });
    const reopenedArtifact = await store.resolveCard("u_1", artifactCard.id, {
      outcome: "undo",
    });
    expect(reopenedArtifact.status).toBe("ready");
    expect(reopenedArtifact.stopReason).toBe("review");

    const { card: errorCard } = await store.upsertCard({
      ownerUserId: "u_1",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-session:bgs_err",
      status: "failed",
      stopReason: "failed",
      kind: "error",
      headline: "Budget exceeded",
      summary: "Run hit $10 cap.",
      rows: [],
      ctaLabel: "Retry",
    });
    await store.resolveCard("u_1", errorCard.id, { outcome: "rejected" });
    const reopenedError = await store.resolveCard("u_1", errorCard.id, {
      outcome: "undo",
    });
    expect(reopenedError.status).toBe("failed");
    expect(reopenedError.stopReason).toBe("failed");
  });

  test("registry import URL pinning and feature flag defaults work strictly", () => {
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
      ),
    ).toBe(true);
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/../../secret.json",
      ),
    ).toBe(false);
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com.evil.com/registry/v1/registry.json",
      ),
    ).toBe(false);
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "http://cdn.agentclientprotocol.com/registry/v1/registry.json",
      ),
    ).toBe(false);
    expect(
      isPinnedOfficialAcpRegistryUrl("https://evil.example.com/agent.json"),
    ).toBe(false);

    expect(parseBackgroundAgentsEnabled("personal", {})).toBe(true);
    expect(parseBackgroundAgentsEnabled("team", {})).toBe(false);
    expect(
      parseBackgroundAgentsEnabled("team", {
        SUPABOTS_BACKGROUND_AGENTS_ENABLED: "true",
      }),
    ).toBe(true);
    expect(
      parseBackgroundAgentsEnabled("personal", {
        SUPABOTS_BACKGROUND_AGENTS_ENABLED: "false",
      }),
    ).toBe(false);
  });
});

describe("admin/gate.ts Background Agents capability rules", () => {
  async function requiredCapabilities(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<string[] | null> {
    const matched = GATED_ROUTES.find((rule) => {
      const methods = Array.isArray(rule.method) ? rule.method : [rule.method];
      return methods.includes(method) && rule.path.test(path);
    });
    if (!matched) return null;

    let result: string[] = [];
    const app = new Hono<{ Variables: AppVariables }>();
    app.all("*", async (context) => {
      result = await matched.needs(context);
      return context.json({ ok: true });
    });
    await app.request(`http://localhost${path}`, {
      method,
      ...(body
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    return result;
  }

  test("gates /api/background-agents with useBots, teamBots (public), and localComputer (local_host / desktop_acp / detect-local)", async () => {
    expect(await requiredCapabilities("GET", "/api/background-agents")).toEqual(
      ["useBots"],
    );
    expect(
      await requiredCapabilities("GET", "/api/bots/bot_1/background-agents"),
    ).toEqual(["useBots"]);
    expect(
      await requiredCapabilities("PUT", "/api/bots/bot_1/background-agents"),
    ).toEqual(["useBots"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents", {
        visibility: "public",
        executionLocality: "remote_http",
        driver: "hermes_gateway",
      }),
    ).toEqual(["useBots", "teamBots"]);

    expect(
      await requiredCapabilities("PATCH", "/api/background-agents/bga_1", {
        visibility: "public",
      }),
    ).toEqual(["useBots", "teamBots"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents", {
        visibility: "private",
        executionLocality: "local_host",
        driver: "acp_stdio",
      }),
    ).toEqual(["useBots", "localComputer"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents", {
        visibility: "private",
        executionLocality: "desktop_bridge",
        driver: "desktop_acp",
      }),
    ).toEqual(["useBots", "localComputer"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents", {
        visibility: "private",
        executionLocality: "sandbox",
        driver: "desktop_acp",
      }),
    ).toEqual(["useBots", "localComputer"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents/detect-local"),
    ).toEqual(["useBots", "localComputer"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents/probe", {
        executionLocality: "local_host",
        driver: "acp_stdio",
      }),
    ).toEqual(["useBots", "localComputer"]);

    expect(
      await requiredCapabilities("POST", "/api/background-agents/probe", {
        executionLocality: "remote_http",
        driver: "hermes_gateway",
      }),
    ).toEqual(["useBots"]);

    // Local subprocess drivers MUST require `localComputer` even when payload spoofs `remote_http`!
    for (const localDriver of [
      "acp_stdio",
      "cli_jsonl",
      "codex_app_server",
      "claude_native",
      "pi_rpc",
    ]) {
      expect(
        await requiredCapabilities("POST", "/api/background-agents/probe", {
          executionLocality: "remote_http",
          driver: localDriver,
        }),
      ).toEqual(["useBots", "localComputer"]);
    }

    expect(
      await requiredCapabilities("POST", "/api/background-agents", {
        visibility: "private",
        executionLocality: "remote_http",
        driver: "hermes_gateway",
      }),
    ).toEqual(["useBots"]);

    // Machine-to-machine callback / MCP / hook / desktop endpoints MUST bypass user gate
    for (const path of [
      "/api/background-agents/mcp/bgs_1",
      "/api/background-agents/mcp/connections/bga_1",
      "/api/background-agents/hooks/claude/bgs_1/Stop",
      "/api/background-agents/callbacks/bgs_1",
      "/api/background-agents/desktop/next",
      "/api/background-agents/desktop/event",
    ]) {
      expect(await requiredCapabilities("POST", path)).toBeNull();
    }
  });
});
