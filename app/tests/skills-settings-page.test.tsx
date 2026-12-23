import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { type Skill, skillKeys } from "@/lib/skills/queries";
import { Route as CapabilitiesRoute } from "@/routes/_authed/_app/capabilities.index";
import { Route as CapabilitiesMemoryRoute } from "@/routes/_authed/_app/capabilities.memory";
import { Route as CapabilitiesSkillsRoute } from "@/routes/_authed/_app/capabilities.skills";
import { Route as LearningRoute } from "@/routes/_authed/settings/learning";
import { settleReactWork } from "./settle-react-work";

/**
 * Tabbed Skills page: Installed (merged Yours + Workspace with preserved owner/admin boundaries),
 * Marketplace, and unified Create & Import.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const skill = (
  slug: string,
  title: string,
  ownerUserId: string | null,
): Skill => ({
  id: slug,
  slug,
  ownerUserId,
  title,
  summary: `${title}, step by step.`,
  instructions: "Do it.",
  grantedTo: [],
  tools: [],
  usableOnYourBots: ownerUserId !== null,
});

function draw(
  edition: "team" | "personal",
  { skills }: { skills?: Skill[] } = {},
) {
  global.fetch = (async () =>
    Response.json({}, { status: 404 })) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "user",
  });
  client.setQueryData(
    skillKeys.list(),
    skills ?? [
      skill("weekly-report", "Weekly report", "me"),
      skill("onboarding", "Onboarding", null),
    ],
  );
  const root = createRootRoute();
  const page = createRoute({
    path: "/skills",
    getParentRoute: () => root,
    component: () => <SkillsSettingsPage creating={false} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("team edition opens Installed tab with SegmentedTabs and preserves read-only workspace boundary", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Skills" });
  expect(
    view.getByRole("radiogroup", { name: "Skills sections" }),
  ).toBeTruthy();
  expect(
    view
      .getByRole("radio", { name: /Installed/i })
      .getAttribute("aria-checked"),
  ).toBe("true");

  expect(view.getByText("Weekly report")).toBeTruthy();
  expect(view.getByText("Onboarding")).toBeTruthy();
  // Own skill has More menu; workspace skill is read-only for non-admin
  expect(
    view.getByRole("button", { name: "More for Weekly report" }),
  ).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "More for Onboarding" }),
  ).toBeNull();
});

test("defaults to Marketplace tab when zero skills are installed", async () => {
  const view = draw("team", { skills: [] });
  await view.findByRole("heading", { name: "Skills" });
  expect(
    view
      .getByRole("radio", { name: /Marketplace/i })
      .getAttribute("aria-checked"),
  ).toBe("true");

  // Switching to Installed shows the clean empty state
  fireEvent.click(view.getByRole("radio", { name: /Installed/i }));
  expect(await view.findByText("No skills installed yet")).toBeTruthy();
});

test("in the personal edition, every-Bot skills open their own per-Bot page", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Skills" });
  const everyBot = view.getByText("Onboarding");
  expect(everyBot.closest("a")?.getAttribute("href")).toBe(
    "/skills/onboarding",
  );
});

test("New skill switches to unified Create & Import tab in both editions", async () => {
  const team = draw("team");
  const teamBtn = await team.findByRole("button", { name: "New skill" });
  fireEvent.click(teamBtn);
  expect(await team.findByText("Import from GitHub")).toBeTruthy();
  expect(team.getByText("Write a skill")).toBeTruthy();
  cleanup();

  const personal = draw("personal");
  const personalBtn = await personal.findByRole("button", {
    name: "New skill",
  });
  fireEvent.click(personalBtn);
  expect(await personal.findByText("Import from GitHub")).toBeTruthy();
  expect(personal.getByText("Write a skill")).toBeTruthy();
});

function redirectOf(
  route: { options: { beforeLoad?: unknown } },
  input: unknown = {},
) {
  try {
    (route.options.beforeLoad as (input: unknown) => void)(input);
  } catch (thrown) {
    return (thrown as { options?: { to?: string; search?: unknown } }).options;
  }
  return undefined;
}

test("Capabilities and Learning open Skills and Memory", () => {
  expect(redirectOf(CapabilitiesRoute as never)?.to).toBe("/skills");
  expect(redirectOf(LearningRoute as never)?.to).toBe("/skills");
  expect(redirectOf(CapabilitiesMemoryRoute as never)?.to).toBe("/memory");
  // The side panel's state travels with the old address.
  expect(
    redirectOf(CapabilitiesSkillsRoute as never, {
      search: { edit: "weekly-report" },
    }),
  ).toMatchObject({
    to: "/skills",
    search: { edit: "weekly-report" },
  });
});
