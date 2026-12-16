import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import {
  ME_PATH,
  meResponse,
  ONBOARDING_ADVANCE_PATH,
  ONBOARDING_COMPLETE_PATH,
  personBody,
} from "./accounts-api";
import { SETUP_CHECKLIST_PATH } from "./admin-settings-api";
import {
  APPROVAL_PREFERENCES_PATH,
  approvalInboxResponse,
  approvalPreferencesBody,
} from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Where somebody is in onboarding lives in the address: `?step=<id>`. A reload stays on the step,
 * browser Back walks back one, and every move is saved, so arriving without a step opens the one
 * they were on. There are two steps at most: Welcome, and the name, which is left out once the name
 * is known. The last step's button is the way out: it completes onboarding, plays its finish and
 * opens the app.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = {
  id: "general",
  name: "General Assistant",
  title: "Everyday work",
  roleDescription: "",
  avatarSeed: "general",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  mine: false,
};

/** A Bot computer row as the server sends it: none configured. */
const NO_COMPUTER = {
  id: "computer",
  scope: "deployment",
  title: "Bot computer",
  required: false,
  status: "needs_setup",
  ready: false,
  detail: "Your admin sets this up.",
  fix: null,
};

const originalFetch = globalThis.fetch;
let saved: number;
let saves: number[];
let completed: boolean;
let completeFail: boolean;
let named: string | null;
/** What the API's `setup-checklist` answers. */
let checklist: { audience: string; rows: unknown[] };
/** Ask before making changes, as the approval preferences say it, and every change asked for. */
let askFirst: boolean;
let askFirstChanges: unknown[];
const defaults = queryClient.getDefaultOptions();

beforeEach(() => {
  // Another file's screens may have cached the signed-in person in the app's one query client.
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  saved = 0;
  saves = [];
  completed = false;
  completeFail = false;
  named = null;
  checklist = {
    audience: "admin",
    rows: [{ ...NO_COMPUTER, status: "ready", ready: true }],
  };
  askFirst = false;
  askFirstChanges = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (path === ME_PATH && method === "GET")
        return meResponse({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: named ?? "maya@example.com",
            needsName: named === null,
            role: "admin",
            onboarding: {
              step: saved,
              completedAt: completed ? "2026-10-23T00:00:00Z" : null,
            },
          },
        });
      if (path === ME_PATH && method === "PATCH") {
        named = (JSON.parse(String(init?.body)) as { name: string }).name;
        return Response.json({
          person: personBody({
            id: "person-1",
            email: "maya@example.com",
            name: named,
            role: "admin",
          }),
        });
      }
      if (path === ONBOARDING_COMPLETE_PATH && method === "POST") {
        if (completeFail)
          return Response.json({ error: "down" }, { status: 503 });
        completed = true;
        return Response.json({
          onboarding: { step: saved, completedAt: "2026-10-23T00:00:00Z" },
        });
      }
      if (path === ONBOARDING_ADVANCE_PATH && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { step?: number };
        if (body.step === undefined) throw new Error("Missing onboarding step");
        saves.push(body.step);
        saved = body.step;
        return Response.json({
          onboarding: { step: saved, completedAt: null },
        });
      }
      const bots = answerBotsList(path, init, { visible: [BOT] });
      if (bots) return bots;
      if (path === SETUP_CHECKLIST_PATH) return Response.json(checklist);
      if (path === APPROVAL_PREFERENCES_PATH && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { enabled?: boolean };
        askFirstChanges.push(body);
        if (body.enabled !== undefined) askFirst = body.enabled;
        return Response.json(approvalPreferencesBody({ enabled: askFirst }));
      }
      {
        const approvals = approvalInboxResponse(path, { enabled: askFirst });
        if (approvals) return approvals;
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

function open(path: string, given?: ReturnType<typeof createMemoryHistory>) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const homeRoute = createRoute({
    path: "/",
    getParentRoute: () => authedRoute,
    component: () => <p>Home</p>,
  });
  const wired = (
    OnboardingRoute as unknown as {
      update: (options: unknown) => typeof OnboardingRoute;
    }
  ).update({
    id: "/onboarding",
    path: "/onboarding",
    getParentRoute: () => authedRoute,
  });
  const history = given ?? createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([homeRoute, wired]),
    ]),
    history,
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router, history });
}

const heading = (view: ReturnType<typeof render>, name: string) =>
  view.findByRole("heading", { name });
const searchOf = (view: ReturnType<typeof open>) =>
  view.router.state.location.search as { step?: string };
/** The phone's Back, at the top left. The desktop's is the same button beside Continue. */
const back = (view: ReturnType<typeof render>) => {
  const found = view.container.querySelector<HTMLButtonElement>(
    '[data-onboarding-back="phone"]',
  );
  if (!found) throw new Error("no Back");
  return found;
};
/** The desktop's list of steps, opened from "Step N of M" above the heading. */
const openSteps = async (view: ReturnType<typeof render>) => {
  fireEvent.click(
    await waitFor(() => {
      const found = view.container.querySelector("[data-onboarding-steps]");
      if (!found) throw new Error("no step menu");
      return found as HTMLElement;
    }),
  );
  return view.findByRole("navigation", { name: "Onboarding steps" });
};
/** The names in the list of steps, without the marks' words. */
const stepNames = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) =>
      item.textContent
        ?.replace(/^\d/, "")
        .replace(/, (done|not yet available)$/, ""),
    );
/** A footer button by name, once it can be pressed. */
const ready = async (view: ReturnType<typeof render>, name: string) => {
  const button = await view.findByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
};
const continueButton = (view: ReturnType<typeof render>) =>
  ready(view, "Continue");
/** The footer's buttons, in order. */
const footerButtons = (view: ReturnType<typeof render>) =>
  Array.from(view.container.querySelectorAll("footer button")).map(
    (button) => button.textContent,
  );
/** How many scenes the intro's reel plays, read from its dots. */
const reelScenes = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll("[data-intro-reel] > [aria-hidden] > span")
    .length;
test("arriving without a step writes the first one into the address, in place", async () => {
  const view = open("/onboarding");

  await heading(view, "Welcome to OpenBot");
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
  // In place: nothing behind it to go Back to inside onboarding.
  expect(view.history.length).toBe(1);
});

// "Hand work to Bots" was read with "Hand" as a noun. "Give" can only be the verb.
test("Welcome says to give work to Bots in plain words", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");
  expect(
    view.getByText(
      "Give work to Bots in plain words. They tell you when it's done.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/Hand work to Bots/)).toBeNull();
});

test("Continue adds a step to the address and to history, and saves it", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  fireEvent.click(await continueButton(view));

  await heading(view, "What should we call you?");
  expect(searchOf(view).step).toBe("name");
  expect(view.history.length).toBe(2);
  await waitFor(() => expect(saves).toContain(3));
});

test("somebody whose name isn't known has two steps: Welcome, then the name", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  expect(stepNames(await openSteps(view))).toEqual([
    "Welcome to OpenBot",
    "What should we call you?",
  ]);
});

test("on every step, its name in the list of steps is its heading", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  const seen: string[] = [];
  for (;;) {
    const h1 = view.container.querySelector(
      `[data-step="${searchOf(view).step}"] h1`,
    );
    const list = await openSteps(view);
    const current = list.querySelector('[aria-current="step"]');
    expect(current?.textContent?.replace(/^\d/, "")).toBe(
      h1?.textContent ?? "",
    );
    seen.push(h1?.textContent ?? "");
    fireEvent.keyDown(list, { key: "Escape" });
    await waitFor(() =>
      expect(
        view.queryByRole("navigation", { name: "Onboarding steps" }),
      ).toBeNull(),
    );
    if (searchOf(view).step === "name") break;
    const step = searchOf(view).step;
    fireEvent.click(await continueButton(view));
    await waitFor(() => expect(searchOf(view).step).not.toBe(step));
  }
  expect(seen).toEqual(["Welcome to OpenBot", "What should we call you?"]);
});

test("Welcome asks when Bots should ask, with Extra vigilant beside the words, not in the picture", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  const permissions = view.getByRole("heading", {
    name: "Choose when Bots ask",
  });
  expect(permissions.tagName).toBe("H2");
  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  // A real control: with the words, and nowhere inside the inert illustration.
  expect(ask.closest("[data-onboarding-intro]")).not.toBeNull();
  expect(ask.closest("[data-onboarding-demo]")).toBeNull();
  expect(ask.closest("[inert]")).toBeNull();
  expect(
    view.container.querySelector("[data-onboarding-demo] [data-intro-reel]"),
  ).not.toBeNull();
});

/*
 * REPORTED ON 0.3.3: "Ask before making changes" read as if turning it off also stopped the asks for
 * deleting, sending, sharing and posting, and the sentence saying they always ask sat under the
 * switch where it was missed. What always asks is said first, above the switch, and the switch says
 * it adds routine changes on top (server/src/approvals/policy.ts: safety before the default).
 */
test("Welcome says what always asks before the switch, and the switch says what it adds, in a few lines", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  const always = view.getByText(
    "Bots ask before they delete, send, share, post, or pay in your apps or on websites.",
  );
  // Above the switch in the reading order, not under it.
  expect(
    always.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // The switch says what it adds, in the words Settings → Approvals uses.
  const row = ask.closest("[data-slot='item']");
  expect(row?.textContent).toContain("Extra vigilant");
  expect(row?.textContent).toContain(
    "Require your approval for every change to your apps, websites, and files, including routine edits and updates.",
  );

  const later = view.getByText("You can change this anytime in Settings.");
  expect(
    ask.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The detail stays in Settings, not on this step.
  expect(view.queryByText(/payments/)).toBeNull();
  expect(view.queryByText(/own workspace/)).toBeNull();
  expect(view.queryByText(/always wait for you/)).toBeNull();
});

test("switching Extra vigilant on Welcome saves it, and moves nothing on", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  await waitFor(() => expect(ask.hasAttribute("data-disabled")).toBe(false));
  expect(ask.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(ask);

  await waitFor(() => expect(askFirstChanges).toEqual([{ enabled: true }]));
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Extra vigilant" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(searchOf(view).step).toBe("welcome");
});

test("with a Bot computer, the intro plays all three scenes", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(reelScenes(view)).toBe(3);
});

test("without a Bot computer, the intro leaves the computer scene out", async () => {
  checklist = { audience: "member", rows: [NO_COMPUTER] };
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  await waitFor(() => expect(reelScenes(view)).toBe(2));
  expect(view.container.querySelector('[data-scene="computer"]')).toBeNull();
});

test("Continue and Back start the new step's picture at the top of its pane", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");
  const pane = () =>
    view.container.querySelector("[data-onboarding-demo]") as HTMLElement;
  pane().scrollTop = 120;

  fireEvent.click(await continueButton(view));

  const name = await heading(view, "What should we call you?");
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(pane().scrollTop).toBe(0);

  pane().scrollTop = 120;
  fireEvent.click(back(view));
  const welcome = await heading(view, "Welcome to OpenBot");
  await waitFor(() => expect(document.activeElement).toBe(welcome));
  expect(pane().scrollTop).toBe(0);
});

test("browser Back goes to the step before, not out of onboarding", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  await act(async () => view.history.back());

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
});

test("Back after Continue returns through history, so Forward still works", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  fireEvent.click(back(view));

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  expect(view.history.canGoBack()).toBe(false);
  await act(async () => view.history.forward());
  expect(await heading(view, "What should we call you?")).toBeTruthy();
});

test("Back on a step opened by reload replaces it with the step before", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");

  fireEvent.click(back(view));

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
  expect(view.history.length).toBe(1);
});

test("on a desktop, a step already passed can be picked from the list", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  // The name step has not been seen yet, so the list only names it.
  const ahead = await openSteps(view);
  expect(
    within(ahead).queryByRole("button", { name: /What should we call you/ }),
  ).toBe(null);
  fireEvent.keyDown(ahead, { key: "Escape" });
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  fireEvent.click(
    within(await openSteps(view)).getByRole("button", { name: /Welcome/ }),
  );

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
  // It has seen the name step, so the list leads back to it.
  fireEvent.click(
    within(await openSteps(view)).getByRole("button", {
      name: /What should we call you/,
    }),
  );
  expect(await heading(view, "What should we call you?")).toBeTruthy();
});

test("a reload stays on the step in the address", async () => {
  const view = open("/onboarding?step=name");

  expect(await heading(view, "What should we call you?")).toBeTruthy();
  expect(searchOf(view).step).toBe("name");
});

test("arriving with no step opens the one the server saved", async () => {
  saved = 3;
  const view = open("/onboarding");

  expect(await heading(view, "What should we call you?")).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("name"));
});

test("a step that isn't one is ignored", async () => {
  const view = open("/onboarding?step=nonsense");

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
});

test("after a reload, Back still returns through history, not a second entry", async () => {
  const first = open("/onboarding?step=welcome");
  await heading(first, "Welcome to OpenBot");
  fireEvent.click(await continueButton(first));
  await heading(first, "What should we call you?");
  const history = first.history;
  first.unmount();
  queryClient.clear();

  // The same history, a new page: what a reload keeps.
  const reloaded = open("/onboarding?step=name", history);
  await heading(reloaded, "What should we call you?");
  fireEvent.click(back(reloaded));

  expect(await heading(reloaded, "Welcome to OpenBot")).toBeTruthy();
  expect(history.length).toBe(2);
  expect(history.canGoBack()).toBe(false);
});

// Saving the name makes it known: the name step stays until onboarding ends, never Welcome again.
test("Get started on the name step saves the name, finishes, plays the orb's finish, then opens the app", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");
  // The frame's primary is the name form's Get started, not a Continue.
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  // Under the orb: on a phone the picture comes first.
  expect(
    view.container.querySelector("[data-onboarding-demo]")?.className,
  ).toContain("row-start-2");

  await userEvent.setup({ document }).type(view.getByLabelText("Name"), "Maya");
  fireEvent.click(view.getByRole("button", { name: "Get started" }));

  await waitFor(() =>
    expect(
      view.container.querySelector(
        '[data-onboarding-finish] [data-state="done"]',
      ),
    ).not.toBeNull(),
  );
  expect(named).toBe("Maya");
  expect(completed).toBe(true);
  expect(view.queryByText("Home")).toBeNull();
  // While the orb finishes, the button says what has happened.
  expect(
    view.getByRole("button", { name: "All set" }).hasAttribute("data-done"),
  ).toBe(true);
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
});

/*
 * A STEP THAT IS GONE. Onboarding once had a step between these two, `selfhost`, saved as 2. An old
 * link or a place saved back then names no step now, and opens the first one like any other
 * address that isn't a step.
 */
test.each([
  ["in the address", "/onboarding?step=selfhost", 0],
  ["saved", "/onboarding", 2],
])(
  "a step that no longer exists, %s, opens Welcome, and the way on still works",
  async (_label, path, stored) => {
    saved = stored;
    const view = open(path);

    expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
    await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
    await waitFor(() => expect(saved).toBe(1));
    expect(saves).not.toContain(2);
    expect(stepNames(await openSteps(view))).toEqual([
      "Welcome to OpenBot",
      "What should we call you?",
    ]);
  },
);

/*
 * A NAME ALREADY KNOWN IS NOT ASKED FOR. The name step leaves the list, and the last step left
 * finishes onboarding in its place.
 */

test("somebody whose name is known sees only Welcome, and Get started opens the app", async () => {
  named = "Maya";
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  const start = await ready(view, "Get started");
  expect(footerButtons(view)).toEqual(["Get started"]);
  // One step: nothing to say where somebody is.
  expect(view.container.querySelector("[data-onboarding-steps]")).toBeNull();
  expect(view.queryByRole("progressbar")).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();

  fireEvent.click(start);

  await waitFor(() => expect(completed).toBe(true));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(view.router.state.location.pathname).toBe("/");
});

test("a name step in the address, once the name is known, opens the last step there is", async () => {
  named = "Maya";
  const view = open("/onboarding?step=name");

  expect(await heading(view, "Welcome to OpenBot")).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
  expect(
    view.queryByRole("heading", { name: "What should we call you?" }),
  ).toBe(null);
});

test("a completion that fails on the last step says so, stays, and can be pressed again", async () => {
  named = "Maya";
  completeFail = true;
  const view = open("/onboarding?step=welcome");
  await heading(view, "Welcome to OpenBot");

  fireEvent.click(await ready(view, "Get started"));

  // The notice is the alert; its sentence sits inside it.
  expect(
    (await view.findByText("Couldn't finish setting up. Try again.")).closest(
      '[role="alert"]',
    ),
  ).not.toBeNull();
  expect(completed).toBe(false);
  expect(view.queryByText("Home")).toBeNull();

  completeFail = false;
  fireEvent.click(await ready(view, "Get started"));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
});
