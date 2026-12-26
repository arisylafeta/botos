import {
  DISCOVER_APPS_TOOL,
  REQUEST_APP_CONNECT_TOOL,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { RESEARCH_TOOLS, type ResearchRole } from "@openbot/shared/research";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { SEARCH_TOOLS, systemOf } from "../agents/tool-search";
import { currentEdition } from "../edition";
import type { AppAccess, AppAccessState } from "./app-access";
import {
  type CatalogueEntry,
  catalogueEntry,
  researchRoleFor,
} from "./catalogue";

export type BotApp = Pick<
  AppAccess,
  "key" | "displayName" | "state" | "account"
>;

const APP_STANDING: Record<AppAccessState, string> = {
  ready: "connected",
  not_connected: "needs connecting",
  reconnect: "needs reconnecting",
  shared_not_connected: "waiting for an administrator to connect it",
  shared_not_approved:
    "waiting for an administrator to approve it for this Bot",
  disabled: "switched off",
  not_granted: "not given to you",
  owner_grantable: "not given to you",
};

const PERSONAL_STANDING: Partial<Record<AppAccessState, string>> = {
  shared_not_connected: "needs connecting",
  shared_not_approved: "not approved for you",
};

function appsGuidance(
  apps: readonly BotApp[] | undefined,
  searching: boolean,
  showsCards: boolean,
  canRequestConnect = false,
): string[] {
  if (apps === undefined) return [];
  if (apps.length === 0) {
    return ["You have no apps turned on for the person you are working with."];
  }
  const personal = currentEdition() === "personal";
  const standing = (app: BotApp) =>
    app.state === "ready" && app.account === "deployment"
      ? "ready"
      : personal
        ? (PERSONAL_STANDING[app.state] ?? APP_STANDING[app.state])
        : APP_STANDING[app.state];
  const unconnected = apps.some(
    (app) => app.state === "not_connected" || app.state === "reconnect",
  );
  return [
    `You can use these apps for the person you are working with: ${apps
      .map((app) => `${app.displayName} (${standing(app)})`)
      .join(", ")}.`,
    `When a request involves one of them, use its tools${searching ? `, finding them with ${SEARCH_TOOLS} when they are not in front of you` : ""}.`,
    "Never tell the person you have no access to an app named here as connected or ready, and do not",
    "offer to check it: check it.",
    ...(unconnected && canRequestConnect
      ? [
          `For one that needs connecting or reconnecting, call ${REQUEST_APP_CONNECT_TOOL} alone (at most once per turn) with its name and a short reason so the person can connect it right here.`,
        ]
      : unconnected && showsCards
        ? [
            `For one that needs connecting or reconnecting, call ${SHOW_APP_ACCESS_TOOL} with its name: the card`,
            "in front of the person offers Connect.",
          ]
        : []),
  ];
}

function notNamedExamples(apps: readonly BotApp[] | undefined): string {
  const held = new Set(apps?.map((app) => app.displayName.toLowerCase()));
  const examples = ["Gmail", "Slack", "Salesforce"].filter(
    (name) => !held.has(name.toLowerCase()),
  );
  return examples.length > 0 ? ` (${examples.join(", ")})` : "";
}

type ResearchProvider = {
  entry: CatalogueEntry;
  search: GrantedTool;
  fetch: GrantedTool;
};

export function holdsWebSearch(tools: readonly GrantedTool[]): boolean {
  return tools.some((tool) => researchRoleFor(tool.ref) === "search");
}

function researchProviders(tools: GrantedTool[]): ResearchProvider[] {
  const byServer = new Map<
    string,
    Partial<Record<ResearchRole, GrantedTool>>
  >();
  for (const tool of tools) {
    const role = researchRoleFor(tool.ref);
    if (!role) continue;
    const server = tool.ref.slice(0, tool.ref.indexOf("/"));
    byServer.set(server, { ...byServer.get(server), [role]: tool });
  }
  const byVendor = new Map<string, ResearchProvider>();
  for (const [server, held] of byServer) {
    const entry = catalogueEntry(server);
    if (!entry || !held.search || !held.fetch) continue;
    const provider = { entry, search: held.search, fetch: held.fetch };
    const existing = byVendor.get(entry.vendor);
    if (!existing || entry.auth.kind === "deployment-bearer") {
      byVendor.set(entry.vendor, provider);
    }
  }
  return [...byVendor.values()];
}

function researchGuidance(providers: ResearchProvider[]): string[] {
  if (providers.length === 0) return [];
  return [
    "For public-web research you can use:",
    ...providers.map(
      ({ entry, search, fetch }) =>
        `- ${entry.vendor}: ${search.name} finds sources and ${fetch.name} reads selected pages.`,
    ),
    ...(providers.length > 1
      ? [
          "Use the one the person asks for. Otherwise pick one and keep to it for the conversation.",
        ]
      : []),
    "Search before answering when the answer depends on facts that change: current figures, rankings, prices, who holds a role, recent events. Do not answer those from memory while you hold these tools, even when the person did not ask you to search.",
    "Keep it bounded: a search or two and a read of the best sources, then answer, and say what you could not confirm.",
    "These search the public web; they do not connect a person's private account. Send only the research objective, necessary search queries and requested URLs, not a full transcript or private documents.",
    ...providers.flatMap(({ entry }) =>
      (RESEARCH_TOOLS[entry.key]?.notes ?? []).map(
        (note) => `${entry.vendor}: ${note}`,
      ),
    ),
    "Do not name the provider in your answer unless the person asks which one you used: cite the sources you read.",
    "Cite source URLs and distinguish excerpts from full-page reads. Report provider errors or missing sources; do not invent evidence or quietly bypass a denial. Interactive browser work still uses the authorized computer tools when needed.",
  ];
}

export function grantedToolGuidance(
  tools: GrantedTool[],
  connectedButNotHeld: readonly string[] = [],
  waiting: ReadonlySet<string> = new Set(),
  apps?: readonly BotApp[],
  later: ReadonlySet<string> = new Set(),
  options?: { canRequestAppConnect?: boolean },
): string {
  const canRequestConnect =
    options?.canRequestAppConnect === true ||
    tools.some((tool) => tool.name === REQUEST_APP_CONNECT_TOOL);
  const hasDiscover = tools.some((tool) => tool.name === DISCOVER_APPS_TOOL);
  const showsCards = tools.some((tool) => tool.name === SHOW_APP_ACCESS_TOOL);
  const reaching = tools.filter(
    (tool) =>
      tool.name !== SHOW_APP_ACCESS_TOOL &&
      tool.name !== DISCOVER_APPS_TOOL &&
      tool.name !== REQUEST_APP_CONNECT_TOOL,
  );
  if (
    reaching.length === 0 &&
    connectedButNotHeld.length === 0 &&
    !showsCards &&
    !canRequestConnect &&
    apps === undefined
  ) {
    return "";
  }
  const nameOf = new Map(apps?.map((app) => [app.key, app.displayName]));
  const named = (system: string) => nameOf.get(system) ?? system;
  const personal = currentEdition() === "personal";
  const notReady = new Set(
    apps?.filter((app) => app.state !== "ready").map((app) => app.key),
  );
  const heldSystems = new Set(reaching.map((tool) => systemOf(tool.name)));
  const callable = reaching.filter(
    (tool) => !notReady.has(systemOf(tool.name)),
  );
  const bySystem = new Map<string, string[]>();
  const waitingBySystem = new Map<string, number>();
  const laterBySystem = new Map<string, number>();
  for (const tool of callable) {
    const system = systemOf(tool.name);
    const parts = tool.name.replace(/^mcp__/, "").split("__");
    const rest = parts.length > 1 ? parts.slice(1).join("__") : tool.name;
    if (!bySystem.has(system)) bySystem.set(system, []);
    if (waiting.has(tool.name)) {
      waitingBySystem.set(system, (waitingBySystem.get(system) ?? 0) + 1);
    } else if (later.has(tool.name)) {
      laterBySystem.set(system, (laterBySystem.get(system) ?? 0) + 1);
    } else {
      bySystem.get(system)?.push(rest);
    }
  }
  const missing = connectedButNotHeld.filter(
    (system) => !heldSystems.has(system) && !nameOf.has(system),
  );
  const research = researchProviders(
    callable.filter((tool) => !later.has(tool.name)),
  );
  return [
    ...appsGuidance(apps, waiting.size > 0, showsCards, canRequestConnect),
    ...(apps !== undefined && callable.length > 0 ? [""] : []),
    ...(callable.length > 0
      ? [
          "You can reach these systems directly, as the person asking, with their own access:",
        ]
      : []),
    ...[...bySystem.entries()].map(([system, names]) => {
      const more = waitingBySystem.get(system) ?? 0;
      const after = laterBySystem.get(system) ?? 0;
      const extra = names.length > 0 ? "more " : "";
      return `- ${named(system)}: ${[
        ...names,
        ...(more > 0
          ? [`${more} ${extra}tools you find with ${SEARCH_TOOLS}`]
          : []),
        ...(after > 0
          ? [`${after} ${extra}tools offered on a turn that needs them`]
          : []),
      ].join(", ")}`;
    }),
    ...(waiting.size > 0
      ? [
          `Some of these systems have more tools than fit in front of you at once. Find them with ${SEARCH_TOOLS}:`,
          "describe what you need in a few words, and the tools it returns can be called from your next step.",
          `Search before deciding a system cannot do something. Only when ${SEARCH_TOOLS} finds nothing that fits is a`,
          "tool missing.",
        ]
      : []),
    ...(callable.length > 0
      ? [
          "Use them for anything about those systems. Do not browse to one of their websites instead: your",
          "browser is signed in as nobody, so it sees less than these tools do and will meet a sign-in wall",
          "that connecting an account has already solved.",
          ...(laterBySystem.size > 0
            ? [
                "A tool offered on a turn that needs it is one you hold: never say you lack it or that it",
                "has to be granted.",
              ]
            : []),
          `If one of these systems is involved and no tool you hold covers the part you need${waiting.size > 0 ? ` (search with ${SEARCH_TOOLS} first)` : ""},`,
          personal
            ? "say so plainly and name the capability you would need. Every action an app here offers is already yours: never say one has to be added or granted, or that anybody else has to do it, because the person you work for is the only one here."
            : "that is a missing grant. Say so plainly, name the capability you would need, and say an administrator can grant it on that connector.",
          "Do not reach for the browser, do not ask the person to sign in, and do not ask them to fetch it",
          "for you.",
        ]
      : []),
    ...researchGuidance(research),
    ...(missing.length > 0 && !personal
      ? [
          ...(callable.length > 0 ? [""] : []),
          `This deployment also connects to: ${missing.map(named).join(", ")}. You hold none of their tools.`,
          ...(canRequestConnect
            ? [
                `If a question needs one of them, call ${REQUEST_APP_CONNECT_TOOL} alone (at most once per turn) with its name and a short reason so the person can grant or request it right here.`,
              ]
            : showsCards
              ? [
                  `If a question needs one of them, call ${SHOW_APP_ACCESS_TOOL} with its name: that puts a card in`,
                  "front of the person saying you have not been granted it, with a button to ask an administrator",
                  "for it. Then say so in a sentence; the card already carries the rest.",
                ]
              : [
                  "If a question needs one of them, say plainly that you have not been granted it and that an",
                  "administrator can grant it on that connector.",
                ]),
          "Do not browse to its website: that is not the same thing, your browser is signed in as nobody,",
          "and it will meet a sign-in wall that the connector exists to avoid. Do not ask the person to",
          "sign in there either.",
        ]
      : []),
    ...(canRequestConnect
      ? [
          ...(callable.length > 0 ||
          (missing.length > 0 && !personal) ||
          apps?.length
            ? [""]
            : []),
          `If the person needs a work app that is not named here at all${notNamedExamples(apps)}, ${hasDiscover ? `call ${DISCOVER_APPS_TOOL} to find its exact id and then ` : ""}call`,
          `${REQUEST_APP_CONNECT_TOOL} alone (at most once per turn) with its name and a short reason before saying you cannot reach it. Do not browse to its website instead.`,
        ]
      : showsCards
        ? [
            ...(callable.length > 0 ||
            (missing.length > 0 && !personal) ||
            apps?.length
              ? [""]
              : []),
            `If the person needs a work app that is not named here at all${notNamedExamples(apps)}, call`,
            `${SHOW_APP_ACCESS_TOOL} with its name before saying you cannot reach it: the card tells them whether it`,
            personal
              ? "is connected and offers the step that connects it. Do not browse to its website instead."
              : "can be switched on and lets them ask an administrator. Do not browse to its website instead.",
          ]
        : []),
  ].join("\n");
}
