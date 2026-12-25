import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupSections } from "@/components/bot-profile/setup";
import {
  ISOLATED_EXPLAINED,
  ISOLATED_MAKING_PUBLIC,
  ISOLATED_PUBLIC_SHARES_LOGINS,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  ISOLATION_WITHDRAWN,
} from "@/lib/agents/isolation";
import { agentQueryOptions } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { AgentProfileStore } from "../../server/src/agents/profile-store";
import type { AgentProfile } from "../../server/src/agents/profile-types";
import { createAgentRoutes } from "../../server/src/agents/routes";
import { settleReactWork } from "./settle-react-work";

/**
 * Editing a Bot that runs on this deployment's own Bot, from its Setup page.
 *
 * A coworker created as "Built in" on a deployment with a managed Bot is stored pointing at that
 * Bot's address, and the profile publishes it, with `builtIn` beside it so a screen can tell. The
 * Connection section already reads that flag and does not show "an internal address they never
 * typed". The General section did not: every in-place edit sent the whole profile back, endpoint
 * included, and `PATCH /api/agents/:id` checks an endpoint it is sent the way it checks one a person
 * typed. `scripts/start.sh` points the managed Bot at `http://localhost:4201/ag-ui`, which that check
 * refuses unless private hosts are opened, so on that deployment a built-in coworker could not be
 * renamed, retitled, redescribed or made public at all.
 *
 * The routes are the server's own, mounted behind `fetch` the way `agent-api-path.test.ts` mounts
 * them, so the refusal is the real one. The Setup sections are drawn in a router of one route, as
 * the Bot's Setup page draws them.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const actor = {
  id: "owner",
  email: "owner@example.test",
  role: "user" as const,
};

/** Every update the store was asked to make, as the route parsed it. */
let updates: Record<string, unknown>[] = [];
/** Whether this person holds "Isolated Bots", as `/api/admin/enterprise/me` answers. */
let mayIsolate = true;

beforeEach(() => {
  updates = [];
  mayIsolate = true;
});

/** The switches as they apply to the person, in the shape the enterprise route answers. */
function me() {
  return Response.json({
    capabilities: { isolatedComputers: mayIsolate },
    enforced: true,
  });
}

function serve(
  ownerUserId = actor.id,
  options: {
    isolated?: boolean;
    isolationAvailable?: boolean;
    visibility?: AgentProfile["visibility"];
    instructions?: string;
    title?: string;
  } = {},
) {
  let profile: AgentProfile = {
    id: "expenses",
    name: "Expenses",
    title: options.title ?? "Finance Operations",
    roleDescription: "Review receipts.",
    avatarSeed: "expenses",
    ownerUserId,
    visibility:
      options.visibility ?? (ownerUserId === actor.id ? "private" : "public"),
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    isolated: options.isolated ?? false,
    ...(options.instructions === undefined
      ? {}
      : { instructions: options.instructions }),
  };
  const store = {
    get: async () => profile,
    update: async (_actor: unknown, _id: string, value: object) => {
      updates.push({ ...value });
      profile = { ...profile, ...value };
      return profile;
    },
  } as unknown as AgentProfileStore;
  const auth: Parameters<typeof createAgentRoutes>[1] = async (
    context,
    next,
  ) => {
    context.set("actor", actor);
    await next();
  };
  const routes = createAgentRoutes(
    store,
    auth,
    undefined,
    undefined,
    true,
    undefined,
    { available: options.isolationAvailable ?? true },
  );
  globalThis.fetch = Object.assign(
    async (
      path: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (path === "/api/admin/enterprise/me") return me();
      if (typeof path !== "string" || !path.startsWith("/api/agents/")) {
        throw new Error(`unexpected ${String(path)}`);
      }
      return routes.request(
        new Request(
          `http://openbot.test${path.slice("/api/agents".length)}`,
          init,
        ),
      );
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** Loads the profile through the real route, as the Setup page does, then draws its sections. */
function Setup() {
  const agent = useQuery(agentQueryOptions("expenses"));
  return agent.data ? <SetupSections agent={agent.data} /> : null;
}

function draw(edition?: "team" | "personal") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (edition)
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Setup }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function rename(view: ReturnType<typeof draw>, to: string) {
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(await view.findByRole("button", { name: /^Name/ }));
  const field = await view.findByDisplayValue("Expenses");
  await user.clear(field);
  await user.type(field, to);
  await user.click(view.getByRole("button", { name: "Save" }));
}

test("the personal edition's Setup has no Visibility or Isolated: one person, one computer", async () => {
  serve();
  const view = draw("personal");
  expect(await view.findByRole("button", { name: /^Name/ })).toBeTruthy();
  expect(view.queryByText("Visibility")).toBeNull();
  expect(view.queryByText("Isolated")).toBeNull();
});

/*
 * The starter Bot's header shows what it does, so what it does is a sentence for the person and
 * its instructions are their own row, labelled as instructions and saved on their own.
 */
test("the starter Bot's Setup edits its instructions apart from what it does", async () => {
  const instructions =
    "You are a personal assistant for one person. Be clear and brief.";
  serve(actor.id, { instructions });
  const view = draw("personal");
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  const described = await view.findByRole("button", { name: /^What it does/ });
  expect(described.textContent).toContain("Review receipts.");
  expect(described.textContent).not.toContain("You are");
  const instructed = view.getByRole("button", { name: /^Instructions/ });
  expect(instructed.textContent).toContain(instructions);

  await user.click(instructed);
  const field = await view.findByDisplayValue(instructions);
  await user.type(field, " I live in Berlin.");
  await user.click(view.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({
    roleDescription: "Review receipts.",
    instructions: `${instructions} I live in Berlin.`,
  });
});

test("a Bot whose instructions are what it does has no separate Instructions row", async () => {
  serve();
  const view = draw("personal");
  expect(
    await view.findByRole("button", { name: /^What it does/ }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Instructions/ })).toBeNull();

  await rename(view, "Receipts");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toHaveProperty("instructions");
});

test("a built-in coworker can be renamed from Setup", async () => {
  serve();
  const view = draw();

  await rename(view, "Receipts");

  await waitFor(() =>
    expect(updates.length + view.queryAllByRole("alert").length).toBe(1),
  );
  expect(view.queryByRole("alert")?.textContent ?? null).toBeNull();
  expect(updates[0]).toMatchObject({ name: "Receipts" });
});

test("someone who cannot manage the Bot reads its setup but cannot open an editor", async () => {
  serve("someone-else");
  const view = draw();

  expect(await view.findByText("Expenses")).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Name/ })).toBeNull();
});

/** The Isolated row's switch, found by the row's own title. */
async function isolatedSwitch(view: ReturnType<typeof draw>) {
  return view.findByRole("switch", { name: "Isolated" });
}

test("the Isolated row gives a Bot a computer of its own through the real route", async () => {
  serve();
  const view = draw();
  const toggle = await isolatedSwitch(view);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    view.getByText("Runs on your computer, alongside your other Bots."),
  ).toBeTruthy();

  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(toggle);

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({ isolated: true });

  // Read back through the route, as the page does on its next load: on, and in effect.
  cleanup();
  const reloaded = draw();
  expect(await reloaded.findByText(ISOLATED_EXPLAINED)).toBeTruthy();
  expect((await isolatedSwitch(reloaded)).getAttribute("aria-checked")).toBe(
    "true",
  );
});

test("an isolated Bot's Visibility row says, before it is made public and while it is, that everyone who uses it shares its computer", async () => {
  serve(actor.id, { isolated: true });
  const view = draw();
  expect(
    await view.findByText(
      `Only you can see it and start conversations with it. ${ISOLATED_MAKING_PUBLIC}`,
    ),
  ).toBeTruthy();
  cleanup();

  serve(actor.id, { isolated: true, visibility: "public" });
  const shared = draw();
  expect(
    await shared.findByText(
      `Everyone on Supabots can find and use it. ${ISOLATED_PUBLIC_SHARES_LOGINS}`,
    ),
  ).toBeTruthy();
  cleanup();

  // A Bot on its person's computer has nothing of its own to share, so nothing more is said.
  serve(actor.id, { visibility: "public" });
  const plain = draw();
  expect(
    await plain.findByText("Everyone on Supabots can find and use it."),
  ).toBeTruthy();
});

test("other edits leave Isolated alone", async () => {
  serve(actor.id, { isolated: true });
  const view = draw();
  await rename(view, "Receipts");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toHaveProperty("isolated");
});

test("a deployment that cannot make a second computer shows the row disabled, and says why", async () => {
  serve(actor.id, { isolationAvailable: false });
  const view = draw();
  const toggle = await isolatedSwitch(view);
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(view.getByText(ISOLATION_UNAVAILABLE)).toBeTruthy();
});

test("somebody an admin has not allowed sees the row disabled, and why", async () => {
  mayIsolate = false;
  serve();
  const view = draw();
  expect(await view.findByText(ISOLATION_NOT_ALLOWED)).toBeTruthy();
  expect((await isolatedSwitch(view)).hasAttribute("data-disabled")).toBe(true);
});

test("an isolated Bot whose owner lost the switch says the admin turned it off, and can still be turned off", async () => {
  mayIsolate = false;
  let agent = {
    id: "expenses",
    name: "Expenses",
    title: "Finance Operations",
    roleDescription: "Review receipts.",
    avatarSeed: "expenses",
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: true,
    canManage: true,
    mine: true,
    assignedToMe: false,
    builtIn: true,
    isolationActive: false,
    isolationOffReason: "admin" as "admin" | null,
  };
  globalThis.fetch = Object.assign(
    async (
      path: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (path === "/api/admin/enterprise/me") return me();
      if (path === "/api/agents/capabilities") {
        return Response.json({
          capabilities: { builtInAvailable: true, isolationAvailable: true },
        });
      }
      if (path === "/api/agents/expenses" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        updates.push(body);
        agent = {
          ...agent,
          isolated: body.isolated,
          isolationOffReason: null,
        };
        return Response.json({ agent });
      }
      if (path === "/api/agents/expenses") return Response.json({ agent });
      throw new Error(`unexpected ${String(path)}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = draw();

  expect(await view.findByText(ISOLATION_WITHDRAWN)).toBeTruthy();
  const toggle = await isolatedSwitch(view);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.hasAttribute("data-disabled")).toBe(false);

  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(toggle);
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({ isolated: false });
});
