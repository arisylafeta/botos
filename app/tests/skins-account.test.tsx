import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UserPreferences } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";
import { SkinAccountSync } from "@/skins/account-sync";
import { SkinPicker } from "@/skins/skin-picker";
import {
  clearSkin,
  getSkinId,
  SKIN_STORAGE_KEY,
  setSkin,
  useSkinId,
} from "@/skins/store";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The skin is saved on the person's account. These drive it the way a person does: the picker on
 * Settings, a reload whose cached skin is not the account's, and signing out on a shared machine.
 * The API is a fake that answers in the shapes OpenBot's endpoints send; the store, the sync, and
 * the picker are real.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

type Sent = { method: string; path: string; body: unknown };

const alice = {
  id: "alice",
  name: "Alice Park",
  email: "alice@example.com",
  role: "user" as const,
  onboarding: null,
};

function preferences(skin: UserPreferences["skin"]): UserPreferences {
  return {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin,
    proactive: "on",
  };
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
let sent: Sent[];
/** Answers keyed by `METHOD path`; anything else is a 404, as an unknown route is. */
let answers: Map<string, () => Promise<Response>>;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  sent = [];
  answers = new Map();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        sent.push({
          method,
          path,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
      }
      const answer = answers.get(`${method} ${path}`);
      if (answer) return answer();
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  clearSkin();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function serve(key: string, body: unknown, status = 200) {
  answers.set(key, async () => Response.json(body, { status }));
}

function signedIn() {
  queryClient.setQueryData(authKeys.currentUser(), alice);
}

function cachedSkin() {
  return window.localStorage.getItem(SKIN_STORAGE_KEY);
}

function SkinProbe() {
  return <output aria-label="Drawn skin">{useSkinId()}</output>;
}

function renderSettings() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SkinAccountSync />
      <SkinProbe />
      <SkinPicker />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  return { view, user };
}

test("picking a skin draws it at once and saves it on the account", async () => {
  signedIn();
  serve(`GET ${PREFERENCES_PATH}`, preferences("openbot"));
  const save = Promise.withResolvers<Response>();
  answers.set(`PATCH ${PREFERENCES_PATH}`, () => save.promise);
  const { view, user } = renderSettings();

  const picker = view.getByRole("combobox", { name: "Skin" });
  await waitFor(() => expect(picker.getAttribute("data-disabled")).toBeNull());
  // The default skin goes by the product's own name, whatever brand.yaml calls it.
  expect(picker.textContent).toContain(appConfig.brand.productName);

  await user.click(picker);
  const option = await view.findByRole("option", { name: /^Tokyo Night/ });
  await user.click(option);

  // Drawn before the server has answered.
  await waitFor(() =>
    expect(view.getByLabelText("Drawn skin").textContent).toBe("tokyo-night"),
  );
  expect(document.documentElement.dataset.skin).toBe("tokyo-night");
  expect(cachedSkin()).toBe("tokyo-night");
  expect(sent).toEqual([
    {
      method: "PATCH",
      path: PREFERENCES_PATH,
      body: { skin: "tokyo-night" },
    },
  ]);

  await act(async () => {
    save.resolve(
      preferencesResponse({ preferences: preferences("tokyo-night") }),
    );
  });
  await waitFor(() =>
    expect(
      queryClient.getQueryData<UserPreferences>(
        userPreferencesQueryOptions("alice").queryKey,
      )?.skin,
    ).toBe("tokyo-night"),
  );
  expect(getSkinId()).toBe("tokyo-night");
  expect(view.queryByRole("alert")).toBeNull();
});

test("the picker lists the VS Code themes and never retired legacy skins", async () => {
  signedIn();
  serve(`GET ${PREFERENCES_PATH}`, preferences("openbot"));
  const { view, user } = renderSettings();

  const picker = view.getByRole("combobox", { name: "Skin" });
  await waitFor(() => expect(picker.getAttribute("data-disabled")).toBeNull());
  await user.click(picker);
  const options = await view.findAllByRole("option");
  const names = options.map((option) => option.textContent ?? "");
  expect(names.some((name) => name.startsWith("SynthWave '84"))).toBe(true);
  expect(names.some((name) => name.startsWith("Catppuccin Mocha"))).toBe(true);
  expect(names.join("\n")).not.toMatch(/openduet|opendots|openfuse|openmuse/i);
});

test("an account still holding a retired legacy skin id falls back to the default, and saves nothing", async () => {
  signedIn();
  serve(
    `GET ${PREFERENCES_PATH}`,
    preferences("openfuse" as UserPreferences["skin"]),
  );
  const { view } = renderSettings();

  const picker = view.getByRole("combobox", { name: "Skin" });
  await waitFor(() => expect(picker.getAttribute("data-disabled")).toBeNull());
  await waitFor(() =>
    expect(view.getByLabelText("Drawn skin").textContent).toBe("openbot"),
  );
  expect(document.documentElement.dataset.skin).toBeUndefined();
  expect(picker.textContent).toContain(appConfig.brand.productName);
  expect(sent).toEqual([]);
});

test("a skin the account could not save is put back, and the picker says so", async () => {
  signedIn();
  setSkin("synthwave84");
  serve(`GET ${PREFERENCES_PATH}`, preferences("synthwave84"));
  const save = Promise.withResolvers<Response>();
  answers.set(`PATCH ${PREFERENCES_PATH}`, () => save.promise);
  const { view, user } = renderSettings();

  const picker = view.getByRole("combobox", { name: "Skin" });
  await waitFor(() => expect(picker.getAttribute("data-disabled")).toBeNull());
  await user.click(picker);
  await user.click(await view.findByRole("option", { name: /^Dracula/ }));
  await waitFor(() => expect(getSkinId()).toBe("dracula"));

  await act(async () => {
    save.resolve(Response.json({ error: "Storage down" }, { status: 503 }));
  });
  expect((await view.findByRole("alert")).textContent).toContain(
    "Couldn't save that skin to your account, so SynthWave '84 is back.",
  );
  expect(view.getByLabelText("Drawn skin").textContent).toBe("synthwave84");
  expect(document.documentElement.dataset.skin).toBe("synthwave84");
  expect(cachedSkin()).toBe("synthwave84");
  expect(
    queryClient.getQueryData<UserPreferences>(
      userPreferencesQueryOptions("alice").queryKey,
    )?.skin,
  ).toBe("synthwave84");
});

test("the account's skin wins over a different one this browser cached", async () => {
  signedIn();
  // What a reload paints first: the cached skin, before the preferences have answered.
  setSkin("dracula");
  const read = Promise.withResolvers<Response>();
  answers.set(`GET ${PREFERENCES_PATH}`, () => read.promise);
  const { view } = renderSettings();
  expect(view.getByLabelText("Drawn skin").textContent).toBe("dracula");

  await act(async () => {
    read.resolve(
      preferencesResponse({ preferences: preferences("tokyo-night") }),
    );
  });
  await waitFor(() =>
    expect(view.getByLabelText("Drawn skin").textContent).toBe("tokyo-night"),
  );
  expect(document.documentElement.dataset.skin).toBe("tokyo-night");
  // And the cache now holds the account's skin, so the next reload paints it straight away.
  expect(cachedSkin()).toBe("tokyo-night");
  // Applying what the account holds saves nothing back to it.
  expect(sent).toEqual([]);
});

test("signing out forgets the cached skin, so the next person starts from the default", async () => {
  signedIn();
  setSkin("synthwave84");
  expect(cachedSkin()).toBe("synthwave84");
  serve("POST /api/auth/sign-out", { success: true });

  await queryClient
    .getMutationCache()
    .build(queryClient, signOutMutationOptions(queryClient))
    .execute(undefined);

  expect(cachedSkin()).toBeNull();
  expect(document.documentElement.dataset.skin).toBeUndefined();
  expect(getSkinId()).toBe("openbot");
  expect(queryClient.getQueryData(authKeys.currentUser())).toBeUndefined();
});

test("a sign-out the server refused keeps the skin", async () => {
  signedIn();
  setSkin("synthwave84");
  serve("POST /api/auth/sign-out", { error: "Try again" }, 500);

  await expect(
    queryClient
      .getMutationCache()
      .build(queryClient, signOutMutationOptions(queryClient))
      .execute(undefined),
  ).rejects.toThrow();
  expect(cachedSkin()).toBe("synthwave84");
  expect(getSkinId()).toBe("synthwave84");
});
