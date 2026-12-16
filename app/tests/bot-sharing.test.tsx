import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharingSections } from "@/components/bot-profile/sharing";
import type { AgentProfile } from "@/lib/agents/queries";
import type { TeamBot, TeamBotsData } from "@/lib/team-bots";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Sharing page: its owner publishes and unpublishes it, an administrator assigns it to
 * groups. Each is offered only to whoever the server lets do it.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  // The kit's dialog waits on its pane's animations to open and close, and happy-dom has none.
  Element.prototype.getAnimations ??= () => [];
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

const PUBLISHED: TeamBot = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  mine: true,
  audience: "team",
  publishedAt: "2026-10-01T00:00:00Z",
  assigned: false,
  visibleToTeam: true,
  people: [],
  groups: [],
  assignments: [],
};

const writes: { url: string; method: string; body: unknown }[] = [];

function serving(data: TeamBotsData, role: "admin" | "user") {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      writes.push({
        url,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({});
    }
    if (url.includes("/api/team-bots")) return Response.json(data);
    if (url.includes("/shared-use/bot/")) return Response.json({ apps: [] });
    if (url.includes("/shared-use")) return Response.json({ requests: [] });
    return Response.json({
      user: { id: "me", role, email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
}

function draw(agent: AgentProfile) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <SharingSections agent={agent} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("an unpublished Bot of yours offers to publish it", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw(BOT);
  const user = userEvent.setup({ document });
  // One row says where it stands and holds the one thing to do about it.
  expect(await view.findByText("Not published")).toBeTruthy();
  expect(view.getByText("Only you can use it.")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Unpublish" })).toBeNull();
  await user.click(view.getByRole("button", { name: "Publish" }));
  const dialog = await view.findByRole("dialog", { name: "Publish Bot" });
  // The whole team unless told otherwise, and the answer is Publish.
  expect(
    within(dialog)
      .getByRole("radio", { name: "The whole team" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(within(dialog).getByRole("button", { name: "Publish" })).toBeTruthy();
});

test("publishing to specific people sends them and their groups", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw(BOT);
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Publish" }));
  const dialog = await view.findByRole("dialog", { name: "Publish Bot" });
  // Both answers are on show; the fields for people and groups come with the second.
  expect(within(dialog).queryByLabelText("People, by email")).toBeNull();
  await user.click(
    within(dialog).getByRole("radio", { name: "People or groups" }),
  );
  await user.type(
    await within(dialog).findByLabelText("People, by email"),
    "a@example.test, b@example.test",
  );
  await user.type(within(dialog).getByLabelText("Groups"), "finance");
  fireEvent.submit(
    (
      within(dialog).getByRole("button", {
        name: "Publish",
      }) as HTMLButtonElement
    ).form as HTMLFormElement,
  );
  await waitFor(() =>
    expect(writes).toContainEqual({
      url: expect.stringContaining("/publication"),
      method: "PUT",
      body: {
        audience: "people",
        emails: ["a@example.test", "b@example.test"],
        groups: ["finance"],
      },
    }),
  );
});

test("a published Bot of yours can be updated, unpublished and its link copied", async () => {
  serving({ teamBots: [PUBLISHED], publishable: [] }, "user");
  const view = draw(BOT);
  expect(await view.findByRole("button", { name: "Unpublish" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Copy link" })).toBeTruthy();
  // Not an administrator: no group assignment.
  expect(view.queryByRole("button", { name: /Assign to a group/ })).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Audience/ }));
  expect(await view.findByRole("button", { name: "Update" })).toBeTruthy();
});

test("an administrator can assign a published Bot to groups but not publish someone else's", async () => {
  serving(
    { teamBots: [{ ...PUBLISHED, mine: false }], publishable: [] },
    "admin",
  );
  const view = draw({ ...BOT, mine: false });
  // The empty state is said in the row that fixes it.
  expect(
    (await view.findByRole("button", { name: /Assign to a group/ }))
      .textContent,
  ).toContain("Not assigned to any group yet.");
  expect(view.queryByRole("button", { name: /Audience/ })).toBeNull();
  expect(view.queryByRole("button", { name: "Update" })).toBeNull();
  expect(view.queryByRole("button", { name: "Unpublish" })).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Assign to a group/ }));
  await user.type(await view.findByLabelText("Group, or *"), "finance");
  fireEvent.submit(
    (view.getByRole("button", { name: "Assign" }) as HTMLButtonElement)
      .form as HTMLFormElement,
  );
  await waitFor(() =>
    expect(writes).toContainEqual(
      expect.objectContaining({ method: "POST", body: { group: "finance" } }),
    ),
  );
});

test("an administrator removes a group a Bot is assigned to", async () => {
  serving(
    {
      teamBots: [{ ...PUBLISHED, mine: false, assignments: ["*", "finance"] }],
      publishable: [],
    },
    "admin",
  );
  const view = draw({ ...BOT, mine: false });
  expect(await view.findByText("Whole team")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Remove finance" }));
  await waitFor(() =>
    expect(writes).toContainEqual(
      expect.objectContaining({ method: "DELETE", body: undefined }),
    ),
  );
  expect(writes.at(-1)?.url).toContain("finance");
});

test("a public Bot that is not published says everyone can already use it", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw({ ...BOT, visibility: "public" });
  expect(
    await view.findByText(/everyone on OpenBot can already use it/),
  ).toBeTruthy();
  expect(view.queryByText(/Only you can use it/)).toBeNull();
});

test("someone else's unpublished private Bot is not described as yours alone", async () => {
  serving({ teamBots: [], publishable: [] }, "admin");
  const view = draw({ ...BOT, mine: false });
  expect(await view.findByText("Not published")).toBeTruthy();
  expect(view.queryByText(/Only you can use it/)).toBeNull();
});
