import type { ApprovalGate } from "../../approvals/types";
import type { AuditStore } from "../../audit";
import type { EntraTokens } from "../../auth/entra-refusal";
import type { ActionPolicy } from "../../computer/policy";
import type {
  CredentialSecretReader,
  CredentialStore,
} from "../../credentials";
import type { Database } from "../../db/client";
import type { pendingAuthorizations } from "../../db/schema";
import type { CheckPrivateShare } from "../../proactive/private-share";
import { BROKERED_PROFILE, type BrokerProvider } from "../access";
import type { ComposioBroker, Decides } from "../broker";
import { McpServerError } from "../mcp";
import type { revokeOAuthToken } from "../oauth";
import type { AccountMode } from "../shared-accounts";
import type { SharedUseGate } from "../shared-use-store";

export type PluginKind = "mcp" | "skill" | "bot";

export type ToolRecord = {
  serverId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  ref: string;
  effect: "read" | "write";
  destructive: boolean;
  labelledRead: boolean;
  grantedTo: string[];
  ownerGrantedTo?: string[];
};

export type WithdrawnGrant = {
  ref: string;
  name: string;
  grantedTo: string[];
};

export type ServerRecord = {
  id: string;
  title: string;
  logo: string | null;
  vendor: string;
  url: string;
  summary: string;
  docsUrl: string;
  provenance: string;
  hasCredential: boolean;
  toolsRefreshedAt: string | null;
  lastError: string | null;
  skippedTools: string[];
  addedBy: string | null;
  dynamicClient: boolean;
  signIn: boolean;
  authScheme: string | null;
  accountMode: "personal" | "shared" | null;
  entraScope: string | null;
  sharedVendorConnected: boolean;
  sharedOnly: boolean;
  ownCredential: boolean;
  ownerGrants: "any" | "admin";
  ownerGrantsChosen: "any" | "admin" | null;
  tools: ToolRecord[];
  withdrawn: WithdrawnGrant[];
};

export type ServerAddress = {
  id: string;
  title: string;
  url: string;
  authScheme: string | null;
  accountMode: AccountMode | null;
};

export type SkillRecord = {
  id: string;
  slug: string;
  ownerUserId: string | null;
  title: string;
  summary: string;
  instructions: string;
  origin: string;
  installedBy: string | null;
  grantedTo: string[];
  tools: string[];
};

export type SkillActor = { id: string; isAdmin: boolean };

export type GrantedPlugins = {
  tools: {
    ref: string;
    toolName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    destructive: boolean;
    read?: boolean;
  }[];
  skills: {
    slug: string;
    title: string;
    summary: string;
    instructions: string;
    tools: string[];
  }[];
};

export type PluginDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

export type BrokeredProbe =
  | { outcome: "nothing"; probe: null }
  | { outcome: "answered"; probe: string }
  | { outcome: "complained"; probe: string; sentence: string }
  | {
      outcome: "unreachable";
      probe: null;
      attempted: string;
      sentence: string;
    };

export const BROKERED_PROBE_OUTCOMES = [
  "nothing",
  "answered",
  "complained",
  "unreachable",
] as const satisfies readonly BrokeredProbe["outcome"][];

export type _ProbeRosterNamesTheWholeUnion = Decides<
  BrokeredProbe["outcome"],
  Record<(typeof BROKERED_PROBE_OUTCOMES)[number], string>
>;

export type RecordedCheck = "unchecked" | "consented" | "checked" | "failed";

export type _ProbeOutcomeLeaves = Decides<
  BrokeredProbe["outcome"],
  {
    nothing: "untouched";
    answered: "checked";
    complained: "failed";
    unreachable: "untouched";
  },
  RecordedCheck | "untouched"
>;

export class OAuthClientReadError extends Error {
  constructor() {
    super("The stored OAuth client could not be read.");
    this.name = "OAuthClientReadError";
  }
}

export class PluginRefusedError extends Error {
  constructor(
    message: string,
    readonly rule: string | null,
  ) {
    super(message);
    this.name = "PluginRefusedError";
  }
}

export class SkillOwnershipConflictError extends PluginRefusedError {
  constructor(slug: string) {
    super(`${slug} belongs to somebody else and cannot be overwritten.`, null);
    this.name = "SkillOwnershipConflictError";
  }
}

export class CatalogueEntryUnknownError extends Error {
  constructor(key: string) {
    super(`${key} is not a server this deployment will connect to.`);
    this.name = "CatalogueEntryUnknownError";
  }
}

export class CustomServerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomServerRefusedError";
  }
}

export class PluginInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginInvariantError";
  }
}

export class SchemaUnstorableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaUnstorableError";
  }
}

export class TokenRefusedError extends McpServerError {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "TokenRefusedError";
  }
}

export type StorableTool = {
  serverId: string;
  name: string;
  vendorName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  effect: "read" | "write" | null;
  destructive: boolean;
  unclassified: boolean;
  declaredRead: boolean;
  version: string | null;
};

export type OAuthClient = {
  clientId: string;
  clientSecret: string;
  authMethod?: string;
};

export type StoredClient = {
  client: OAuthClient;
  registeredAt: Date | null;
};

export type AccessToken = {
  accessToken: string;
  expiresInSeconds?: number;
  refreshToken?: string;
};

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type PendingAuthorization = typeof pendingAuthorizations.$inferSelect;

export type BrokeredDisconnectReason =
  | "self"
  | "person_removed"
  | "admin"
  | "mode_switched"
  | "context_changed"
  | "mcp_server_removed";

export type ConnectionFootprint = {
  app: string;
  vendorUserId: string;
  authProvider: string;
};

export type PluginStoreOptions = {
  approvalGate?: ApprovalGate;
  privateShareCheck?: CheckPrivateShare;
  sharedUse?: SharedUseGate;
  database: Database;
  auditStore: AuditStore;
  credentials: CredentialSecretReader & CredentialStore;
  encryptionKey: string;
  policy: () => ActionPolicy;
  callVendor?: (
    connection: {
      url: string;
      token?: string;
      actorId?: string;
      botId?: string;
      threadId?: string;
      accountId?: string;
    },
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{
    text: string;
    isError: boolean;
    accountGone?: true;
    actionNotAllowed?: true;
  }>;
  exchangeRefreshToken?: (input: {
    tokenUrl: string;
    client: OAuthClient;
    refreshToken: string;
  }) => Promise<AccessToken>;
  registerClient?: (input: {
    registrationUrl: string;
    redirectUri: string;
  }) => Promise<OAuthClient | null>;
  revokeOAuthToken?: typeof revokeOAuthToken;
  broker?: ComposioBroker;
  brokerProvider: BrokerProvider;
  redirectUri?: string;
  deploymentId?: string;
  entra?: EntraTokens;
};

export const NUL = "\0";
export const LISTING_REVISION = 1;
export const INVALID_CLIENT = "invalid_client";
export const INVALID_GRANT = "invalid_grant";
export const OFFERABLE_TOOL_NAME = /^[a-zA-Z0-9_-]+$/;
export const DEPLOYMENT_ACTOR = "deployment";
export const UNATTRIBUTED_ACTOR = "unattributed";
export const TOKEN_TIMEOUT_MS = 10_000;
export const CLIENT_REREGISTRATION_BACKOFF_MS = 5 * 60_000;
export const IDENTITY_ACTION =
  /(_GET_ME|_PROFILE|_CURRENT_USER|_USER_INFO|_WHOAMI|_GET_SHOP_DETAILS)$/;
export const MEMORY_TOOLS_SERVER = "memory";
export const BROKERED_ID_PREFIXES = Object.values(BROKERED_PROFILE);
export const BROKERED_SCREEN_NAMES = Object.entries(BROKERED_PROFILE);
