import type { CuratedTransportKind } from "./connector-types";

export type CatalogueAuth =
  | { kind: "none" }
  | { kind: "deployment-bearer"; header?: string }
  | { kind: "builtin" }
  | {
      kind: "user-oauth";
      authorizationUrl: string;
      tokenUrl: string;
      revokeUrl: string;
      userinfoUrl?: string;
      scopes: readonly string[];
      clientRegistration?: "dynamic";
      registrationUrl?: string;
      authorizationParams?: Readonly<Record<string, string>>;
    };

export type CatalogueEntry = {
  key: string;
  title: string;
  vendor: string;
  summary: string;
  personalSummary?: string;
  teamOnly?: true;
  host: string | null;
  hostPattern?: string;
  path: string;
  auth: CatalogueAuth;
  writeTools: readonly string[];
  transport?: CuratedTransportKind;
  readTools?: readonly string[];
  docsUrl: string;
};

const EXA_READ_TOOLS = Object.freeze([
  "web_search_exa",
  "web_fetch_exa",
  "web_search_advanced_exa",
]);

const FIRECRAWL_WRITE_TOOLS = Object.freeze([
  "firecrawl_crawl",
  "firecrawl_agent",
  "firecrawl_interact",
  "firecrawl_interact_stop",
  "firecrawl_feedback",
  "firecrawl_search_feedback",
]);

const FIRECRAWL_READ_TOOLS = Object.freeze([
  "firecrawl_search",
  "firecrawl_scrape",
  "firecrawl_map",
  "firecrawl_parse",
]);

const TREG_WRITE_TOOLS = Object.freeze([
  "call",
  "call_media",
  "catalog_request",
  "feedback",
  "review",
  "mark",
]);

const TREG_READ_TOOLS = Object.freeze([
  "catalog_search",
  "catalog_get",
  "task_status",
  "call_result",
  "resources_list",
  "balance",
  "my_tools",
]);

const MONID_WRITE_TOOLS = Object.freeze(["monid_run"]);

const MONID_READ_TOOLS = Object.freeze([
  "monid_discover",
  "monid_inspect",
  "monid_balance",
]);

export const CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  {
    key: "parallel",
    title: "Parallel Search",
    vendor: "Parallel",
    summary:
      "Public-web search and source extraction. Free anonymous access for light use.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "parallel-authenticated",
    title: "Parallel Search (API key)",
    vendor: "Parallel",
    summary:
      "Public-web search and extraction using this deployment's Parallel API key.",
    personalSummary:
      "Public-web search and extraction using your Parallel API key.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "exa",
    title: "Exa Search",
    vendor: "Exa",
    summary:
      "Public-web search and page reading. Free rate-limited access without a key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "exa-authenticated",
    title: "Exa Search (API key)",
    vendor: "Exa",
    summary:
      "Public-web search and page reading using this deployment's Exa API key.",
    personalSummary:
      "Public-web search and page reading using your Exa API key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    auth: { kind: "deployment-bearer", header: "x-api-key" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "firecrawl",
    title: "Firecrawl",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping. Free access without a key offers search, scrape and parse.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "none" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },
  {
    key: "firecrawl-authenticated",
    title: "Firecrawl (API key)",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping using this deployment's Firecrawl API key.",
    personalSummary:
      "Public-web search and page scraping using your Firecrawl API key.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },
  {
    key: "treg",
    title: "Treg",
    vendor: "Treg",
    summary:
      "Pay-per-call tool catalog across 150+ providers, using the Treg account of whoever is asking.",
    personalSummary:
      "Pay-per-call tool catalog across 150+ providers, using your Treg account.",
    host: "https://treg.to",
    path: "/mcp/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://treg.to/oauth/authorize",
      tokenUrl: "https://treg.to/oauth/token",
      revokeUrl: "https://treg.to/oauth/revoke",
      scopes: Object.freeze(["treg:catalog", "treg:call", "treg:read"]),
      clientRegistration: "dynamic",
      registrationUrl: "https://treg.to/oauth/register",
    },
    writeTools: TREG_WRITE_TOOLS,
    readTools: TREG_READ_TOOLS,
    docsUrl: "https://treg.to/llms.txt",
  },
  {
    key: "treg-authenticated",
    title: "Treg (API key)",
    vendor: "Treg",
    summary:
      "Pay-per-call tool catalog across 150+ providers using this deployment's Treg org token.",
    personalSummary:
      "Pay-per-call tool catalog across 150+ providers using your Treg org token.",
    host: "https://treg.to",
    path: "/mcp/",
    auth: { kind: "deployment-bearer" },
    writeTools: TREG_WRITE_TOOLS,
    readTools: TREG_READ_TOOLS,
    docsUrl: "https://treg.to/llms.txt",
  },
  {
    key: "monid",
    title: "Monid",
    vendor: "Monid",
    summary:
      "Pay-per-call AI agent tool registry and gateway, using the Monid account of whoever is asking.",
    personalSummary:
      "Pay-per-call AI agent tool registry and gateway, using your Monid account.",
    host: "https://mcp.monid.ai",
    path: "/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.app.monid.ai/oauth/authorize",
      tokenUrl: "https://clerk.app.monid.ai/oauth/token",
      revokeUrl: "https://clerk.app.monid.ai/oauth/token/revoke",
      userinfoUrl: "https://clerk.app.monid.ai/oauth/userinfo",
      scopes: Object.freeze([
        "openid",
        "profile",
        "email",
        "offline_access",
        "user:org:read",
      ]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.monid.ai/oauth/register",
    },
    writeTools: MONID_WRITE_TOOLS,
    readTools: MONID_READ_TOOLS,
    docsUrl: "https://monid.ai/docs/guide/quickstart-mcp",
  },
  {
    key: "google-drive",
    title: "Google Drive",
    vendor: "Google",
    summary: "Files in the Drive of whoever is asking.",
    personalSummary: "Files in your Drive.",
    teamOnly: true,
    host: "https://www.googleapis.com",
    path: "/drive/v3",
    transport: "google-drive-rest",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      scopes: Object.freeze(["https://www.googleapis.com/auth/drive.readonly"]),
      authorizationParams: Object.freeze({
        access_type: "offline",
        prompt: "consent",
      }),
    },
    writeTools: Object.freeze(["create_file", "copy_file"]),
    readTools: Object.freeze([
      "search_files",
      "list_recent_files",
      "get_file_metadata",
      "read_file_content",
    ]),
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  {
    key: "notion",
    title: "Notion",
    vendor: "Notion",
    summary: "Pages and databases of whoever is asking.",
    personalSummary: "Your pages and databases.",
    teamOnly: true,
    host: "https://mcp.notion.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.notion.com/authorize",
      tokenUrl: "https://mcp.notion.com/token",
      revokeUrl: "https://mcp.notion.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.notion.com/register",
    },
    writeTools: Object.freeze([
      "notion-convert-page-to-skill",
      "notion-create-attachment",
      "notion-create-comment",
      "notion-create-database",
      "notion-create-file-upload",
      "notion-create-folder",
      "notion-create-pages",
      "notion-create-view",
      "notion-duplicate-page",
      "notion-move-pages",
      "notion-update-data-source",
      "notion-update-folder",
      "notion-update-page",
      "notion-update-view",
    ]),
    readTools: Object.freeze([
      "notion-search",
      "notion-connector-search",
      "notion-memory-search",
      "notion-get-tool-access",
      "notion-get-self",
      "notion-download-skill",
      "notion-get-enabled-skills",
      "notion-fetch",
      "notion-get-file-download-urls",
      "notion-list-private-pages",
      "notion-list-shared-pages",
      "notion-list-favorite-pages",
      "notion-list-recent-pages",
      "notion-list-page-backlinks",
      "notion-view-version",
      "notion-get-version-changes",
      "notion-download-attachment",
      "notion-get-comments",
      "notion-get-suggested-edit",
      "notion-get-teams",
      "notion-get-groups",
      "notion-get-users",
      "notion-get-async-task",
      "notion-query-data-sources",
      "notion-query-multiple-data-sources",
      "notion-query-meeting-notes",
      "notion-search-agents",
      "notion-query-sessions",
      "notion-search-sessions",
      "notion-get-session-status",
      "notion-wait-session",
      "notion-list-session-events",
      "notion-read-session-event",
      "notion-calendar-list-calendars",
      "notion-calendar-list-events",
      "notion-calendar-list-coworkers-events",
      "notion-calendar-list-calendar-resources",
      "notion-calendar-list-contacts",
    ]),
    docsUrl: "https://developers.notion.com/guides/mcp/build-mcp-client",
  },
  {
    key: "routines",
    title: "Routines",
    vendor: "Supabots",
    summary:
      "Standing instructions a Bot runs on a schedule, as whoever scheduled them.",
    personalSummary: "Standing instructions your Bots run on a schedule.",
    host: "builtin://routines",
    path: "/",
    transport: "builtin-routines",
    auth: Object.freeze({ kind: "builtin" }),
    writeTools: Object.freeze([
      "create_routine",
      "update_routine",
      "delete_routine",
      "create_trigger",
      "pause_trigger",
      "resume_trigger",
      "delete_trigger",
      "create_goal",
      "update_goal",
      "run_goal",
      "pause_goal",
      "resume_goal",
      "complete_goal",
    ]),
    docsUrl: "https://github.com/CopilotKit/OpenBot/blob/main/docs/routines.md",
  },
]);
