import { describe, expect, test } from "bun:test";
import {
  GetBotNotificationSettingsResponse,
  GetNotificationSettingsResponse,
  LinkChatDestinationResponse,
  ListDeliveriesResponse,
  ListDestinationsResponse,
  ListDevicesResponse,
  ListNotificationTransportsResponse,
  ListVoiceSessionsResponse,
  RegisterDeviceResponse,
  UpdateBotNotificationSettingsResponse,
  UpdateNotificationSettingsResponse,
  VerifyPhoneDestinationResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

const PROJECT_ID = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";
const DEVICE_ID = "0b6c1f7e-2d3a-4b5c-9d8e-7f6a5b4c3d2e";
const CREATED = new Date("2026-01-01T00:00:00.000Z");

/** A fake coworker carrying v1 delivery, lifecycle routing and product telemetry. */
function fakeCoworker() {
  const bindings = [
    {
      id: "binding-1",
      ownerUserId: ADMIN.id,
      channelId: "chan-1",
      agentId: "bot-1",
      threadId: "thread-1",
      transport: "sms" as const,
      identity: "+14155550123",
      realm: "AC1",
      address: "+14155550123",
      mentionId: null,
      enabled: true,
      optedOutAt: null,
      createdAt: CREATED,
    },
    {
      id: "binding-off",
      ownerUserId: ADMIN.id,
      channelId: "chan-1",
      agentId: "bot-1",
      threadId: "thread-1",
      transport: "slack" as const,
      identity: "U1",
      realm: "T1",
      address: "D1",
      mentionId: null,
      enabled: false,
      optedOutAt: null,
      createdAt: CREATED,
    },
  ];
  const devices: Array<Record<string, unknown>> = [];
  const removed: string[] = [];
  const telemetry: unknown[] = [];
  const routingState: Record<string, unknown> = {
    progress: "all",
    decision: ["push"],
    question: "all",
    attention: "all",
  };
  const notify: Record<string, string> = { "bot-1": "all" };
  const scope = {
    ownerUserId: ADMIN.id,
    channelId: "chan-1",
    agentId: "bot-1",
    threadId: "thread-1",
  };
  const store = {
    listBindings: async () => bindings,
    devices: async () => devices,
    history: async () => [
      {
        id: "out-1",
        ...scope,
        dedupeKey: "k",
        bindingId: "binding-1",
        deviceId: null,
        transport: "sms",
        text: "Done",
        kind: "reply",
        requestId: null,
        state: "delivered",
        providerId: "SM1",
        error: null,
        createdAt: CREATED,
      },
    ],
    removeBinding: async (_owner: string, id: string) => {
      removed.push(id);
    },
    removeDevice: async (_owner: string, id: string) => {
      removed.push(id);
    },
    registerDevice: async (input: Record<string, unknown>) => {
      const device = { ...input, enabled: true, createdAt: CREATED };
      devices.push(device);
      return device;
    },
    challenge: async () => "11111111-2222-4333-8444-555555555555",
    readChallenge: async () => null,
    consumeChallenge: async () => false,
    bind: async () => bindings[0],
  };
  const coworker = {
    delivery: {
      authenticated: {
        store,
        router: { receiveNative: async () => ({}) },
        scopeFor: async () => scope,
        listConversations: async () => ({ channels: [], nextCursor: null }),
        history: async () => [],
        slack: {},
        twilio: {
          config: { accountSid: "AC1" },
          startVerification: async () => {},
          checkVerification: async () => true,
        },
        pushProjectId: PROJECT_ID,
      },
      webhooks: { router: {}, store, scopeFor: async () => scope },
    },
    lifecycle: {
      profiles: {
        get: async (_actor: unknown, id: string) =>
          id === "bot-1"
            ? { id, name: "Ada", ownerUserId: ADMIN.id, deletedAt: null }
            : null,
        list: async () => [],
      },
      lifecycle: {
        routing: async () => ({ ...routingState }),
        setRouting: async (_u: string, kind: string, value: unknown) => {
          routingState[kind] = value;
        },
        get: async (_u: string, agentId: string) => ({
          agentId,
          paused: false,
          pausedAt: null,
          notify: notify[agentId] ?? "all",
        }),
        setNotify: async (_u: string, agentId: string, value: string) => {
          notify[agentId] = value;
        },
        pausedFor: async () => [],
        notifyFor: async () => notify,
      },
      activity: {},
      reset: {},
    },
    productTelemetry: {
      consume: async (_actor: string, event: unknown) => {
        telemetry.push(event);
      },
    },
  };
  return { coworker, devices, removed, telemetry, routingState };
}

function harness(as: "admin" | "member" | null = "admin") {
  const fake = fakeCoworker();
  const h = createExtensionHarness({ as, args: { 34: fake.coworker } });
  return { ...h, ...fake };
}

describe("API v2 Extensions — Deliveries & Destinations", () => {
  test("GET /people/me/deliveries maps v1 outbox history into DeliveryPage", async () => {
    const { call } = harness();
    const body = await expectSchema<{
      deliveries: Array<Record<string, unknown>>;
    }>(await call("GET", "/people/me/deliveries"), ListDeliveriesResponse);
    expect(body.deliveries).toEqual([
      {
        id: "out-1",
        transport: "sms",
        kind: "reply",
        state: "delivered",
        error: null,
        conversationId: "chan-1",
        botId: "bot-1",
        createdAt: CREATED.toISOString(),
      },
    ]);
  });

  test("GET /people/me/destinations lists enabled bindings only", async () => {
    const { call } = harness();
    const body = await expectSchema<{ destinations: Array<{ id: string }> }>(
      await call("GET", "/people/me/destinations"),
      ListDestinationsResponse,
    );
    expect(body.destinations.map((d) => d.id)).toEqual(["binding-1"]);
  });

  test("link-chat answers a one-time code with an expiry", async () => {
    const { call } = harness();
    const body = await expectSchema<{ command: string }>(
      await call("POST", "/people/me/destinations/link-chat", {
        platform: "teams",
        conversationId: "chan-1",
        botId: "bot-1",
      }),
      LinkChatDestinationResponse,
    );
    expect(body.command).toContain("link ");
  });

  test("verify-phone answers a verification id", async () => {
    const { call } = harness();
    await expectSchema(
      await call("POST", "/people/me/destinations/verify-phone", {
        phone: "+14155550123",
        conversationId: "chan-1",
        botId: "bot-1",
      }),
      VerifyPhoneDestinationResponse,
    );
  });

  test("confirm-phone with an unknown verification is a 400 problem", async () => {
    const { call } = harness();
    const res = await call("POST", "/people/me/destinations/confirm-phone", {
      verificationId: "11111111-2222-4333-8444-555555555555",
      code: "123456",
    });
    await assertProblem(res, 400);
  });

  test("DELETE a destination answers 204", async () => {
    const { call, removed } = harness();
    const res = await call("DELETE", "/people/me/destinations/binding-1");
    expect(res.status).toBe(204);
    expect(removed).toEqual(["binding-1"]);
  });

  test("another person's destinations are a 403 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("GET", "/people/someone-else/destinations"),
      403,
      "forbidden_person_scope",
    );
  });
});

describe("API v2 Extensions — Devices", () => {
  test("PUT registers a device and GET lists it", async () => {
    const { call } = harness();
    const registered = await expectSchema<{ device: Record<string, unknown> }>(
      await call("PUT", `/people/me/devices/${DEVICE_ID}`, {
        token: "ExponentPushToken[abc123]",
        projectId: PROJECT_ID,
        platform: "ios",
      }),
      RegisterDeviceResponse,
    );
    expect(registered.device).toEqual({
      id: DEVICE_ID,
      platform: "ios",
      createdAt: CREATED.toISOString(),
    });
    const list = await expectSchema<{ devices: unknown[] }>(
      await call("GET", "/people/me/devices"),
      ListDevicesResponse,
    );
    expect(list.devices).toHaveLength(1);
  });

  test("PUT with a token from another push project is a 400 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("PUT", `/people/me/devices/${DEVICE_ID}`, {
        token: "ExponentPushToken[abc123]",
        projectId: "00000000-0000-4000-8000-000000000000",
        platform: "ios",
      }),
      400,
    );
  });

  test("DELETE a device answers 204", async () => {
    const { call, removed } = harness();
    const res = await call("DELETE", `/people/me/devices/${DEVICE_ID}`);
    expect(res.status).toBe(204);
    expect(removed).toEqual([DEVICE_ID]);
  });

  test("another person's devices are a 403 problem", async () => {
    const { call } = harness("member");
    await assertProblem(
      await call("DELETE", `/people/${ADMIN.id}/devices/${DEVICE_ID}`),
      403,
      "forbidden_person_scope",
    );
  });
});

describe("API v2 Extensions — Notification settings", () => {
  test("GET /notification-transports lists the configured transports", async () => {
    const { call } = harness();
    const body = await expectSchema<{
      notificationTransports: Array<{ id: string }>;
    }>(
      await call("GET", "/notification-transports"),
      ListNotificationTransportsResponse,
    );
    expect(body.notificationTransports.map((t) => t.id)).toEqual([
      "push",
      "slack",
      "teams",
      "sms",
    ]);
  });

  test("GET and PATCH notification routing round-trip through v1", async () => {
    const { call, routingState } = harness();
    const before = await expectSchema<{ routing: Record<string, unknown> }>(
      await call("GET", "/people/me/notification-settings"),
      GetNotificationSettingsResponse,
    );
    expect(before.routing.decision).toEqual(["push"]);
    const after = await expectSchema<{ routing: Record<string, unknown> }>(
      await call("PATCH", "/people/me/notification-settings", {
        routing: { question: ["sms", "push"] },
      }),
      UpdateNotificationSettingsResponse,
    );
    expect(after.routing.question).toEqual(["sms", "push"]);
    expect(routingState.question).toEqual(["sms", "push"]);
  });

  test("PATCH with an unknown transport is a 400 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("PATCH", "/people/me/notification-settings", {
        routing: { progress: ["carrier-pigeon"] },
      }),
      400,
    );
  });

  test("bot notification settings read and update", async () => {
    const { call } = harness();
    await expectSchema(
      await call("GET", "/people/me/bot-notification-settings/bot-1"),
      GetBotNotificationSettingsResponse,
    );
    const updated = await expectSchema<{ notify: string; botId: string }>(
      await call("PATCH", "/people/me/bot-notification-settings/bot-1", {
        notify: "needs_input",
      }),
      UpdateBotNotificationSettingsResponse,
    );
    expect(updated).toEqual({ botId: "bot-1", notify: "needs_input" });
  });
});

describe("API v2 Extensions — Delivery not configured (fallbacks)", () => {
  test("reads answer empty schema-valid pages and defaults", async () => {
    const { call } = createExtensionHarness();
    await expectSchema(
      await call("GET", "/people/me/deliveries"),
      ListDeliveriesResponse,
    );
    await expectSchema(
      await call("GET", "/people/me/destinations"),
      ListDestinationsResponse,
    );
    await expectSchema(
      await call("GET", "/people/me/devices"),
      ListDevicesResponse,
    );
    await expectSchema(
      await call("GET", "/notification-transports"),
      ListNotificationTransportsResponse,
    );
    const settings = await expectSchema<{ routing: Record<string, unknown> }>(
      await call("GET", "/people/me/notification-settings"),
      GetNotificationSettingsResponse,
    );
    expect(settings.routing.progress).toBe("all");
  });

  test("writes are clean 503 problems, never 404", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/people/me/destinations/link-chat", {
        platform: "slack",
        conversationId: "chan-1",
        botId: "bot-1",
      }),
      503,
      "delivery_not_configured",
    );
    await assertProblem(
      await call("PUT", `/people/me/devices/${DEVICE_ID}`, {
        token: "ExponentPushToken[abc]",
        projectId: PROJECT_ID,
        platform: "android",
      }),
      503,
      "delivery_not_configured",
    );
  });
});

describe("API v2 Extensions — Voice", () => {
  test("voice configuration without a provider is a 503 voice_not_configured problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("GET", "/voice-configuration"),
      503,
      "voice_not_configured",
    );
  });

  test("starting a call without a provider is a 503 problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/conversations/chan-1/voice-calls", {}),
      503,
      "voice_not_configured",
    );
  });

  test("voice sessions without a store are a 503 problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("GET", "/conversations/chan-1/voice-sessions"),
      503,
    );
  });

  test("an empty voice session page satisfies the schema", () => {
    expect(
      ListVoiceSessionsResponse.safeParse({ sessions: [], nextCursor: null })
        .success,
    ).toBe(true);
  });
});

describe("API v2 Extensions — Product events", () => {
  test("POST /product-events accepts and drops after telemetry removal, answering 204", async () => {
    const { call, telemetry } = harness();
    const event = {
      kind: "result_viewed",
      threadId: "thread-1",
      messageId: "msg-1",
      surface: "web",
    };
    const res = await call("POST", "/product-events", event);
    expect(res.status).toBe(204);
    expect(telemetry).toEqual([]);
  });

  test("POST /product-events with telemetry off is accepted and dropped", async () => {
    const { call } = createExtensionHarness();
    const res = await call("POST", "/product-events", {
      kind: "result_viewed",
      threadId: "t",
      messageId: "m",
      surface: "web",
    });
    expect(res.status).toBe(204);
  });

  test("app errors and nudge events answer 204", async () => {
    const { call } = createExtensionHarness();
    expect(
      (
        await call("POST", "/app-errors", {
          source: "window_error",
          type: "TypeError",
          message: "x",
          surface: "web",
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await call("POST", "/nudge-events", {
          nudge: "star",
          action: "shown",
          place: "card",
          surface: "web",
        })
      ).status,
    ).toBe(204);
  });

  test("a non-object event is a 400 problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/app-errors", [1, 2]),
      400,
      "invalid_event",
    );
  });

  test("signed out is a 401 problem", async () => {
    const { call } = createExtensionHarness({ as: null });
    await assertProblem(await call("POST", "/product-events", {}), 401);
    await assertProblem(await call("GET", "/people/me/devices"), 401);
  });
});
