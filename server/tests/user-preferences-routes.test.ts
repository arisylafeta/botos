import { expect, test } from "bun:test";
import {
  DEFAULT_USER_PREFERENCES,
  type UserPreferences,
} from "@openbot/shared/user-preferences";
import { Hono } from "hono";
import type { UserPreferencesStore } from "../src/user-preferences";
import { userPreferencesRoutes } from "../src/user-preferences-routes";

function fixture() {
  const state = new Map<string, UserPreferences>();
  const store: UserPreferencesStore = {
    claimStarterTour: async () => {},
    read: async (id) => state.get(id) ?? DEFAULT_USER_PREFERENCES,
    patch: async (id, patch) => {
      const current = { ...DEFAULT_USER_PREFERENCES, ...state.get(id) };
      // Like the store: a dismissed notice is added to the ones already saved.
      const dismissedNotices = [
        ...new Set([
          ...current.dismissedNotices,
          ...(patch.dismissedNotices ?? []),
        ]),
      ];
      const saved = { ...current, ...patch, dismissedNotices };
      state.set(id, saved);
      return saved;
    },
  };
  function appFor(userId: string | null, available = true) {
    return new Hono().route(
      "/api/settings/preferences",
      userPreferencesRoutes(
        async (context, next) => {
          if (!userId) return context.json({ error: "Sign in" }, 401);
          context.set("actor", {
            id: userId,
            email: `${userId}@example.com`,
            role: "user",
          });
          await next();
        },
        available ? store : undefined,
      ),
    );
  }
  return { state, appFor };
}

const path = "/api/settings/preferences";
function patch(body: unknown) {
  return {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

test("preferences default to thread and persist separately for each authenticated user", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect(await (await alice.request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    },
  });
  const saved = await alice.request(
    path,
    patch({ messageListEmphasis: "agent" }),
  );
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    },
  });
  expect(await (await appFor("bob").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    },
  });
});

test.each([
  {},
  null,
  { selfHostBannerDismissed: "yes" },
  { messageListEmphasis: "invalid" },
  { narration: "always" },
  { narration: null },
  { messageListEmphasis: "agent", userId: "bob" },
  { skin: "retired-skin" },
  { skin: "" },
  { skin: null },
  { proactive: "sometimes" },
  { proactive: true },
  { proactive: null },
  { starterTourDismissed: true },
  { starterTourDismissed: false },
  { starterTourDismissed: null },
  { starterTourChannelId: "replacement" },
  { dismissedNotices: [] },
  { dismissedNotices: "star-on-github" },
  { dismissedNotices: ["Star On GitHub"] },
  { dismissedNotices: [42] },
  { noticesDue: ["star-on-github"] },
])("rejects invalid or extra preference fields: %j", async (body) => {
  const { appFor, state } = fixture();
  expect((await appFor("alice").request(path, patch(body))).status).toBe(400);
  expect(state.size).toBe(0);
});

test("refuses malformed JSON, unauthenticated callers, and unavailable storage", async () => {
  const { appFor, state } = fixture();
  expect(
    (await appFor("alice").request(path, { method: "PATCH", body: "{" }))
      .status,
  ).toBe(400);
  for (const request of [undefined, patch({ messageListEmphasis: "agent" })]) {
    expect((await appFor(null).request(path, request)).status).toBe(401);
    expect((await appFor("alice", false).request(path, request)).status).toBe(
      503,
    );
  }
  expect(state.size).toBe(0);
});

test("saves the self-host banner dismissal without touching message list emphasis", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(
    path,
    patch({ selfHostBannerDismissed: true }),
  );
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: true,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    },
  });
  expect(await (await appFor("bob").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    },
  });
});

test("keeps the person's narration choice without touching the others, and starts with none made", async () => {
  // The Browser page asks before the first recording, and the microphone stays closed until it is answered.
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect((await (await alice.request(path)).json()).preferences.narration).toBe(
    null,
  );
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(path, patch({ narration: "on" }));
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: "on",
      skin: "openbot",
      proactive: "on",
    },
  });
  await alice.request(path, patch({ narration: "off" }));
  expect(
    (await (await appFor("alice").request(path)).json()).preferences.narration,
  ).toBe("off");
  expect(
    (await (await appFor("bob").request(path)).json()).preferences.narration,
  ).toBe(null);
});

test("saves the skin on the account without touching the other preferences", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(path, patch({ skin: "opendots" }));
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "opendots",
      proactive: "on",
    },
  });
  // Another browser signed in as Alice reads the same skin; Bob keeps the default.
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "opendots",
      proactive: "on",
    },
  });
  expect(
    (
      (await (await appFor("bob").request(path)).json()) as {
        preferences: UserPreferences;
      }
    ).preferences.skin,
  ).toBe("openbot");
});

test("a skin OpenBot does not ship is refused with the skins it does", async () => {
  const { appFor } = fixture();
  const refused = await appFor("alice").request(
    path,
    patch({ skin: "retired-skin" }),
  );
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain(
    "openbot, openduet, opendots, openfuse",
  );
});

test("a tab opened before OpenMuse was renamed still saves it, under OpenFuse's id", async () => {
  const { appFor } = fixture();
  const saved = await appFor("alice").request(
    path,
    patch({ skin: "openmuse" }),
  );
  expect(saved.status).toBe(200);
  expect(
    ((await saved.json()) as { preferences: UserPreferences }).preferences.skin,
  ).toBe("openfuse");
  expect(
    (
      (await (await appFor("alice").request(path)).json()) as {
        preferences: UserPreferences;
      }
    ).preferences.skin,
  ).toBe("openfuse");
});

test("check-ins start on, and a person's off is kept without touching the others", async () => {
  // Off stops every one of this person's Bots checking in; the default keeps them checking.
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect((await (await alice.request(path)).json()).preferences.proactive).toBe(
    "on",
  );
  await alice.request(path, patch({ skin: "openduet" }));
  const saved = await alice.request(path, patch({ proactive: "off" }));
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openduet",
      proactive: "off",
    },
  });
  expect(
    (await (await appFor("bob").request(path)).json()).preferences.proactive,
  ).toBe("on");
  await alice.request(path, patch({ proactive: "on" }));
  expect(
    (await (await appFor("alice").request(path)).json()).preferences.proactive,
  ).toBe("on");
});

test("a dismissed notice is added to the ones already answered, and never taken back off", async () => {
  // shared/notices.ts: either answer to a nudge is saved, so no device shows it again.
  const { appFor } = fixture();
  const alice = appFor("alice");
  const first = await alice.request(
    path,
    patch({ dismissedNotices: ["star-on-github"] }),
  );
  expect(first.status).toBe(200);
  expect(
    ((await first.json()) as { preferences: UserPreferences }).preferences
      .dismissedNotices,
  ).toEqual(["star-on-github"]);
  await alice.request(path, patch({ dismissedNotices: ["another-notice"] }));
  await alice.request(path, patch({ dismissedNotices: ["star-on-github"] }));
  await alice.request(path, patch({ skin: "openduet" }));
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: ["star-on-github", "another-notice"],
      narration: null,
      skin: "openduet",
      proactive: "on",
    },
  });
  expect(
    (
      (await (await appFor("bob").request(path)).json()) as {
        preferences: UserPreferences;
      }
    ).preferences.dismissedNotices,
  ).toEqual([]);
});
