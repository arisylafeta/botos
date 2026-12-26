/**
 * Pure leaf types, error hierarchy, and protocol contracts for the plugins/MCP subsystem.
 * Imports nothing from the rest of the server so every plugin module and extension can depend on it
 * without introducing import cycles.
 */

/** Fixed actor id used by single-user deployments (matches auth/dev-actor without importing auth). */
export const DEV_ACTOR_ID = "dev-local-user";

/** Reserved argument key for passing a vendor action version through a transport call. */
export const VERSION_ARG = "__version";

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type ListedTool = McpTool & {
  vendorName?: string;
  effect?: "read" | "write";
  destructive?: boolean;
  unclassified?: boolean;
  declaredRead?: boolean;
  version?: string;
};

export const FINGERPRINT_BRAND: unique symbol = Symbol("FingerprintedMcpTool");

export type FingerprintedMcpTool = ListedTool & {
  readonly [FINGERPRINT_BRAND]: true;
  readonly sha256Digest: string;
  /** Always false for untrusted remote MCP servers, even when readOnlyHint is true. */
  readonly effectiveReadOnly: boolean;
};

export type McpCallResult = {
  text: string;
  isError: boolean;
  truncated: boolean;
  accountGone?: true;
  actionNotAllowed?: true;
};

export type TransportKind =
  | "mcp"
  | "google-drive-rest"
  | "builtin-routines"
  | "composio"
  | "arcade";

export type CuratedTransportKind = Exclude<
  TransportKind,
  "composio" | "arcade"
>;

export type BrokerProvider = Extract<TransportKind, "composio" | "arcade">;

export type VendorListConnection = {
  url: string;
  token?: string;
  tokenHeader?: string;
  actorId?: string;
  botId?: string;
};

export type VendorCallConnection = VendorListConnection & {
  threadId?: string;
  accountId?: string;
  /** Optional SHA-256 fingerprint pinned at grant/refresh time for post-grant rug-pull checks. */
  expectedFingerprint?: string;
};

export type VendorTransport = {
  listNeedsCredential: boolean;
  listIsThisCode?: boolean;
  listTools(connection: VendorListConnection): Promise<ListedTool[]>;
  callTool(
    connection: VendorCallConnection,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult>;
};

/** Clean SPI connection context for ConnectorTransport implementations. */
export type ResolvedConnection = VendorCallConnection & {
  readonly serverId?: string;
  readonly trustedFirstParty?: boolean;
};

export type ConnectorToolCall = {
  readonly name: string;
  readonly args: Record<string, unknown>;
};

export type ConnectorToolResult = McpCallResult;

/** Target Pi-minimalist connector SPI implemented by core transports and opt-in broker extensions. */
export interface ConnectorTransport {
  readonly kind: string;
  listTools(
    conn: ResolvedConnection,
    signal: AbortSignal,
  ): Promise<readonly FingerprintedMcpTool[]>;
  callTool(
    conn: ResolvedConnection,
    call: ConnectorToolCall,
    signal: AbortSignal,
  ): Promise<ConnectorToolResult>;
}

const FIELD_SCHEME_NAMES = [
  "API_KEY",
  "BASIC",
  "BEARER_TOKEN",
  "BASIC_WITH_JWT",
  "S2S_OAUTH2",
] as const;

export type FieldScheme = (typeof FIELD_SCHEME_NAMES)[number];

export function isFieldScheme(scheme: string | null): scheme is FieldScheme {
  return (
    scheme !== null &&
    (FIELD_SCHEME_NAMES as readonly string[]).includes(scheme)
  );
}

/** Parses an optional vendor boolean flag; returns null when present with a non-boolean value. */
export function flagOf(value: unknown, whenAbsent: boolean): boolean | null {
  if (value === undefined || value === null) return whenAbsent;
  return typeof value === "boolean" ? value : null;
}

const CONSENT_SCHEME_NAMES = ["OAUTH2", "DCR_OAUTH"] as const;
export type ConsentScheme = (typeof CONSENT_SCHEME_NAMES)[number];

const NO_CREDENTIAL_SCHEME_NAMES = ["NO_AUTH"] as const;
export type NoCredentialScheme = (typeof NO_CREDENTIAL_SCHEME_NAMES)[number];

export type RecordedScheme = FieldScheme | ConsentScheme | NoCredentialScheme;

export const SCHEME_KINDS = ["key", "consent", "none", "unreadable"] as const;
export type SchemeKind = (typeof SCHEME_KINDS)[number];

export type Decides<
  Vocabulary extends string,
  Answers extends Record<Vocabulary, Value>,
  Value extends string = string,
> = Answers;

export function schemeKind(scheme: string | null): SchemeKind {
  if (isFieldScheme(scheme)) return "key";
  if (scheme === null) return "unreadable";
  if ((NO_CREDENTIAL_SCHEME_NAMES as readonly string[]).includes(scheme)) {
    return "none";
  }
  if ((CONSENT_SCHEME_NAMES as readonly string[]).includes(scheme)) {
    return "consent";
  }
  return "unreadable";
}

export class BrokerRefusalError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BrokerRefusalError";
  }
}

export class BrokerAccountGoneError extends BrokerRefusalError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BrokerAccountGoneError";
  }
}

export class BrokerAccountHeldError extends BrokerRefusalError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BrokerAccountHeldError";
  }
}

export function brokerSentence(error: unknown): string | null {
  return error instanceof BrokerRefusalError ? error.message : null;
}
