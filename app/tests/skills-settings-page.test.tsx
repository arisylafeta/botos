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
import { cleanup, render, within } from "@testing-library/react";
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
 * Simplified Skills page: Installed (merged Yours + Workspace with preserved owner/admin boundaries)
 * above Discover, with zero tab clutter or Learning noise.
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
  { written = true }: { written?: boolean } = {},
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
  if (written) {
    client.setQueryData(skillKeys.list(), [
      skill("weekly-report", "Weekly report", "me"),
      skill("onboarding", "Onboarding", null),
    ]);
  }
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

function section(view: ReturnType<typeof draw>, heading: string) {
  const title = view.getByRole("heading", { name: heading });
  return title.closest("section") as HTMLElement;
}

test("team edition merges your skills and read-only workspace skills into one Installed list with no tab bar", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Skills" });
  expect(view.queryByRole("radiogroup")).toBeNull();
  const installed = section(view, "Installed");
  expect(within(installed).getByText("Weekly report")).toBeTruthy();
  expect(within(installed).getByText("Onboarding")).toBeTruthy();
  // Own skill has More menu; workspace skill is read-only for non-admin
  expect(
    within(installed).getByRole("button", { name: "More for Weekly report" }),
  ).toBeTruthy();
  expect(
    within(installed).queryByRole("button", { name: "More for Onboarding" }),
  ).toBeNull();
});

test("in the personal edition, every-Bot skills open their own per-Bot page", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Skills" });
  const installed = section(view, "Installed");
  const everyBot = within(installed).getByText("Onboarding");
  expect(everyBot.closest("a")?.getAttribute("href")).toBe(
    "/skills/onboarding",
  );
});

test("New skill opens the side panel in team edition and /skills/new in personal edition", async () => {
  const team = draw("team");
  const teamLink = await team.findByRole("link", { name: "New skill" });
  expect(teamLink.getAttribute("href")).toBe("/skills?new=true");
  cleanup();

  const personal = draw("personal");
  const personalLink = await personal.findByRole("link", { name: "New skill" });
  expect(personalLink.getAttribute("href")).toBe("/skills/new");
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
