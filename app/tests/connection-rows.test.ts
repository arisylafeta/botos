import { expect, test } from "bun:test";
import { brandLogos, isDarkMark } from "@/lib/connections/brand-logos";
import { connectionRows, personalConnectionRows } from "@/lib/connections/rows";
import type { LinkedAccount } from "@/lib/identity/queries";
import type { CatalogueItem } from "@/lib/plugins/queries";
import { appBody, type TodayServer } from "./apps-api";

/**
 * The one list on Connections: apps, apps on the organisation's account, and the GitHub and Slack
 * links, as rows of the same kind, with what is already in use first.
 */

const drive = {
  key: "google-drive",
  title: "Google Drive",
  summary: "Files in your Drive.",
  auth: "user-oauth",
} as CatalogueItem;

const app = (
  id: string,
  title: string,
  provenance = "composio",
  more: Partial<TodayServer> = {},
) => appBody({ id, title, summary: "", logo: null, provenance, ...more });

const link = (
  provider: "github" | "slack",
  status: LinkedAccount["status"] = "active",
): LinkedAccount => ({
  id: `link-${provider}`,
  provider,
  title: provider,
  handle: "dana",
  status,
  createdAt: "2026-10-01T00:00:00Z",
});

const none = {
  catalogue: [],
  brokered: [],
  shared: [],
  connected: new Set<string>(),
  links: [],
  providers: { github: false, slack: false },
};

test("apps, team apps and account links are one list, in use first", () => {
  const rows = connectionRows({
    ...none,
    catalogue: [drive],
    brokered: [app("composio-gmail", "Gmail")],
    shared: [app("composio-linear", "Linear")],
    connected: new Set(["composio-gmail"]),
    providers: { github: true, slack: false },
  });
  expect(rows.map((row) => [row.key, row.state])).toEqual([
    ["composio-gmail", "connected"],
    ["composio-linear", "team"],
    ["google-drive", "available"],
    ["github", "available"],
  ]);
});

test("a link this deployment cannot make is not offered", () => {
  const rows = connectionRows({ ...none });
  expect(rows).toEqual([]);
});

test("a server added by its address is its own tile, named by where it lives", () => {
  const server = (id: string, signIn: boolean, url: string) =>
    app(id, id, "custom", { url, signIn });
  const rows = connectionRows({
    ...none,
    byUrl: [
      server("deepwiki", false, "https://mcp.deepwiki.com/mcp"),
      server("fireflies", true, "https://api.fireflies.ai/mcp"),
      server("notes", true, "https://notes.example.com/mcp"),
    ],
    connected: new Set(["notes"]),
  });
  expect(
    rows.map((row) => [
      row.key,
      row.state,
      row.summary,
      row.noAccount ?? false,
      row.notConnected ?? false,
      row.action ?? null,
    ]),
  ).toEqual([
    // Needs no account: on as soon as it is added.
    ["deepwiki", "connected", "mcp.deepwiki.com", true, false, null],
    ["notes", "connected", "notes.example.com", false, false, null],
    // Signs each person in, and this person hasn't: the tile opens its page, which offers Connect
    // beside the switch that removes it. No press-to-connect, or that switch could not be reached.
    ["fireflies", "available", "api.fireflies.ai", false, true, null],
  ]);
});

test("a link already made is listed even where it can no longer be made, by its handle", () => {
  const rows = connectionRows({ ...none, links: [link("slack")] });
  expect(rows).toEqual([
    expect.objectContaining({
      key: "slack",
      state: "connected",
      summary: "@dana",
    }),
  ]);
});

test("a link the provider stopped accepting asks to be reconnected", () => {
  const rows = connectionRows({
    ...none,
    links: [link("github", "needs_reconnect")],
  });
  expect(rows[0]?.state).toBe("needs_reconnect");
});

test("GitHub is listed once: the Composio GitHub app goes behind GitHub's own page", () => {
  const brokered = [
    app("composio-github", "GitHub"),
    app("composio-gmail", "Gmail"),
  ];
  expect(
    connectionRows({
      ...none,
      brokered,
      providers: { github: true, slack: false },
    }).map((row) => row.key),
  ).toEqual(["composio-gmail", "github"]);
  // Without the GitHub link on offer, the Composio app is the only GitHub there is, so it stays.
  expect(connectionRows({ ...none, brokered }).map((row) => row.key)).toEqual([
    "composio-github",
    "composio-gmail",
  ]);
});

test("and the same for Arcade's GitHub app, which is the same vendor through the other broker", () => {
  expect(
    connectionRows({
      ...none,
      brokered: [
        app("arcade-github", "GitHub", "arcade"),
        app("arcade-gmail", "Gmail", "arcade"),
      ],
      providers: { github: true, slack: false },
    }).map((row) => row.key),
  ).toEqual(["arcade-gmail", "github"]);
});

/**
 * A key app's tile says it takes a key before anybody opens it, so the form on its page is no
 * surprise. Reported from OpenBot Desktop 0.3.3, where every key app read as one more sign-in.
 * Once it is connected the tile goes back to the app's own line.
 */
test("a key app nobody has connected says it needs a key; a sign-in app does not", () => {
  const keyed = (id: string, title: string, authScheme: string) =>
    app(id, title, "composio", { authScheme });
  const rows = connectionRows({
    ...none,
    brokered: [
      keyed("composio-_1password", "1Password", "API_KEY"),
      keyed("composio-mixpanel", "Mixpanel", "BASIC"),
      keyed("composio-gmail", "Gmail", "OAUTH2"),
      keyed("composio-posthog", "PostHog", "API_KEY"),
    ],
    connected: new Set(["composio-posthog"]),
  });
  expect(rows.map((row) => [row.key, row.summary])).toEqual([
    ["composio-posthog", ""],
    ["composio-_1password", "Needs a key from 1Password"],
    ["composio-mixpanel", "Needs a key from Mixpanel"],
    ["composio-gmail", ""],
  ]);
});

test("Treg and Monid appear as first-party rows in both Personal and Team editions", () => {
  const treg = {
    key: "treg",
    title: "Treg",
    summary: "Pay-per-call tool catalog.",
    auth: "user-oauth",
    oneStep: true,
  } as CatalogueItem;
  const tregKey = {
    key: "treg-authenticated",
    title: "Treg (API key)",
    summary: "Pay-per-call tool catalog with API key.",
    auth: "deployment-bearer",
    oneStep: false,
  } as CatalogueItem;
  const monid = {
    key: "monid",
    title: "Monid",
    summary: "Pay-per-call AI agent tool registry.",
    auth: "user-oauth",
    oneStep: true,
  } as CatalogueItem;

  // Personal edition: Treg and Monid are one-click Connect, Treg (API key) is Set up.
  const personal = personalConnectionRows({
    ...none,
    catalogue: [treg, tregKey, monid],
    added: new Set(),
  });
  expect(personal.map((row) => [row.key, row.state, row.action])).toEqual([
    ["treg", "available", "connect"],
    ["treg-authenticated", "available", "setup"],
    ["monid", "available", "connect"],
  ]);

  // Team edition (admin): un-added one-step dynamic OAuth apps appear with direct Connect.
  const teamAdmin = connectionRows({
    ...none,
    catalogue: [treg, monid],
    added: new Set(),
    canAddCatalogue: true,
  });
  expect(
    teamAdmin.map((row) => [row.key, row.state, row.action, row.notConnected]),
  ).toEqual([
    ["treg", "available", "connect", false],
    ["monid", "available", "connect", false],
  ]);

  // Team edition (member): un-added apps appear without direct add-on-press; added ones connect directly.
  const teamMember = connectionRows({
    ...none,
    catalogue: [treg, monid],
    added: new Set(["treg"]),
    canAddCatalogue: false,
  });
  expect(
    teamMember.map((row) => [
      row.key,
      row.state,
      row.action ?? null,
      row.notConnected,
    ]),
  ).toEqual([
    ["treg", "available", "connect", true],
    ["monid", "available", null, false],
  ]);
});

test("Treg and Monid resolve to their own domain favicons and are not dark marks", () => {
  expect(brandLogos("treg")).toEqual([
    "https://www.google.com/s2/favicons?domain=treg.to&sz=64",
  ]);
  expect(brandLogos("treg-authenticated")).toEqual([
    "https://www.google.com/s2/favicons?domain=treg.to&sz=64",
  ]);
  expect(brandLogos("monid")).toEqual([
    "https://www.google.com/s2/favicons?domain=monid.ai&sz=64",
  ]);
  expect(isDarkMark("treg", "Treg")).toBe(false);
  expect(isDarkMark("monid", "Monid")).toBe(false);
});

test("Team edition includes deployment-bearer catalogue apps (e.g. Treg (API key)) with action setup and flags errored servers as needs_reconnect", () => {
  const tregKey = {
    key: "treg-authenticated",
    title: "Treg (API key)",
    summary: "Treg with a shared API key.",
    auth: "deployment-bearer",
  } as CatalogueItem;

  // Before added: available with action "setup"
  const available = connectionRows({
    ...none,
    catalogue: [tregKey],
    added: new Set(),
    canAddCatalogue: true,
  });
  expect(available).toEqual([
    expect.objectContaining({
      key: "treg-authenticated",
      state: "available",
      action: "setup",
      noAccount: true,
    }),
  ]);

  // Added and healthy: connected ("On")
  const healthy = connectionRows({
    ...none,
    catalogue: [tregKey],
    added: new Set(["treg-authenticated"]),
    errored: new Set(),
  });
  expect(healthy[0]?.state).toBe("connected");

  // Added with lastError (e.g. bad/revoked API key): MUST be needs_reconnect, NOT green connected
  const brokenTeam = connectionRows({
    ...none,
    catalogue: [tregKey],
    added: new Set(["treg-authenticated"]),
    errored: new Set(["treg-authenticated"]),
    byUrl: [
      app("custom-mcp", "Custom MCP", "custom", {
        url: "https://custom.example.com/mcp",
        signIn: false,
        lastError: "401 Unauthorized",
      }),
    ],
  });
  expect(brokenTeam.map((r) => [r.key, r.state])).toEqual([
    ["treg-authenticated", "needs_reconnect"],
    ["custom-mcp", "needs_reconnect"],
  ]);

  // Personal edition also flags errored key apps as needs_reconnect
  const brokenPersonal = personalConnectionRows({
    catalogue: [tregKey],
    added: new Set(["treg-authenticated"]),
    errored: new Set(["treg-authenticated"]),
    brokered: [],
    connected: new Set(),
    links: [],
    providers: { github: false, slack: false },
  });
  expect(brokenPersonal[0]?.state).toBe("needs_reconnect");
});

test("Composio NO_AUTH directory apps (e.g. DeepWiki MCP) render as keyless On and flag errors as needs_reconnect", () => {
  const deepwikiHealthy = app(
    "composio-deepwiki_mcp",
    "DeepWiki MCP",
    "composio",
    {
      authScheme: "NO_AUTH",
    },
  );
  const deepwikiBroken = app(
    "composio-deepwiki_broken",
    "DeepWiki Broken",
    "composio",
    {
      authScheme: "NO_AUTH",
      lastError: "Upstream 502",
    },
  );

  const rows = connectionRows({
    ...none,
    brokered: [deepwikiHealthy, deepwikiBroken],
  });

  expect(
    rows.map((r) => [
      r.key,
      r.state,
      r.noAccount ?? false,
      r.notConnected ?? false,
    ]),
  ).toEqual([
    ["composio-deepwiki_mcp", "connected", true, false],
    ["composio-deepwiki_broken", "needs_reconnect", true, false],
  ]);
});
