import { BROKERED_PROFILE, type BrokerProvider } from "./access";
import {
  BrokerAccountGoneError,
  BrokerAccountHeldError,
  BrokerRefusalError,
  brokerSentence,
  type ConsentScheme,
  type Decides,
  type FieldScheme,
  flagOf,
  isFieldScheme,
  type NoCredentialScheme,
  type RecordedScheme,
  SCHEME_KINDS,
  type SchemeKind,
  schemeKind,
} from "./connector-types";
import type { AccountRef } from "./shared-accounts";

export {
  BrokerAccountGoneError,
  BrokerAccountHeldError,
  BrokerRefusalError,
  brokerSentence,
  type ConsentScheme,
  type Decides,
  type FieldScheme,
  flagOf,
  isFieldScheme,
  type NoCredentialScheme,
  type RecordedScheme,
  SCHEME_KINDS,
  type SchemeKind,
  schemeKind,
};

export type BrokerField = {
  name: string;
  label: string;
  help: string;
  required: boolean;
  secret: boolean;
  default?: string;
};

export const BROKER_FIELD_KEYS = [
  "name",
  "label",
  "help",
  "required",
  "secret",
  "default",
] as const satisfies readonly (keyof Required<BrokerField>)[];

type _BrokerFieldKeysNameTheWholeShape = Decides<
  keyof Required<BrokerField>,
  Record<(typeof BROKER_FIELD_KEYS)[number], string>
>;

export type BrokerConnection =
  | { kind: "consent" }
  | { kind: "self-registering" }
  | { kind: "fields"; authScheme: FieldScheme }
  | { kind: "no-auth" }
  | { kind: "unsupported"; reason: string };

export type BrokerApp = {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  categories: string[];
  actionCount: number;
  classifiedCount: number | null;
  permissionCount: number | null;
  scopedActionCount: number | null;
  connection: BrokerConnection;
};

export type AuthConfigOutcome = "created" | "standing" | "not-needed";

export type GrantState =
  | {
      action: string;
      state: "authorized";
      scopes: string[];
      authorization: "held" | "not-required";
    }
  | { action: string; state: "needs-consent"; scopes: string[] }
  | { action: string; state: "needs-operator"; missing: string[] }
  | { action: string; state: "unknown"; reason: string };

export type AuthorizationFlow = {
  status(
    id: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ status: string; userId: string | null; scopes: string[] }>;
  confirmReturn(
    q: { handle: string; vendorUserId: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ authorizationId: string } | { mismatch: true }>;
};

export type BrokerAccount = {
  accountId: string | null;
  identity: string | null;
  connectedAt: string | null;
};

export type ConnectedAppBroker = {
  grantIsLocal: boolean;
  authorizations: AuthorizationFlow | null;
  grantsFor(q: { toolkit: string; account: AccountRef }): Promise<GrantState[]>;
  authProviderOf(toolkit: string): Promise<string | null>;
  listApps(): Promise<BrokerApp[]>;
  ensureAuthConfig(config: {
    toolkit: string;
    name: string;
    connection: BrokerConnection;
  }): Promise<AuthConfigOutcome>;
  deleteAuthConfig(toolkit: string): Promise<void>;
  authorize(request: {
    account: AccountRef;
    toolkit: string;
    returnUrl: string;
    action?: string;
    another?: boolean;
  }): Promise<{ redirectUrl: string; authorizationId: string | null }>;
  accountsOf?(request: {
    account: AccountRef;
    toolkit: string;
  }): Promise<BrokerAccount[]>;
  isConnected(request: {
    account: AccountRef;
    toolkit: string;
  }): Promise<boolean>;
  revoke(request: { account: AccountRef; toolkit: string }): Promise<boolean>;
  connectionFields(request: {
    toolkit: string;
    authScheme: FieldScheme;
  }): Promise<BrokerField[]>;
  connectionGuideUrl?(request: {
    toolkit: string;
    authScheme: FieldScheme;
  }): Promise<string | null>;
  connectWithFields(request: {
    account: AccountRef;
    toolkit: string;
    authScheme: FieldScheme;
    values: Record<string, string>;
  }): Promise<{ accountId: string }>;
  revokeAccount(accountId: string): Promise<void>;
  accountName(request: {
    account: AccountRef;
    toolkit: string;
  }): Promise<string | null>;
};

export type ComposioBroker = ConnectedAppBroker;

export class BrokerUnconfiguredError extends BrokerRefusalError {
  constructor(provider: BrokerProvider, reader: "operator" | "person") {
    const { envVar } = BROKERED_PROFILE[provider];
    super(
      reader === "person"
        ? "Connecting apps isn't set up yet, so nothing was asked. Ask an admin to set it up."
        : `Connecting apps isn't set up on this deployment, so nothing was asked. Set ${envVar} to make these apps available. Until it is set there is nothing to connect, nothing to grant and no tool from these apps for a Bot to call.`,
    );
    this.name = "BrokerUnconfiguredError";
  }
}

export class BrokerReturnUrlError extends BrokerRefusalError {
  readonly operatorMessage: string;

  constructor(provider: BrokerProvider, address: "unbuilt" | "not-a-web-page") {
    const { vendor } = BROKERED_PROFILE[provider];
    super(
      address === "unbuilt"
        ? "Supabots has no address to bring you back to, so connecting didn't start. Nothing was asked of your account. Ask an admin to set Supabots' address."
        : "Supabots' return address isn't a web address, so connecting didn't start. Nothing was asked of your account. Ask an admin to fix Supabots' address.",
    );
    this.operatorMessage =
      address === "unbuilt"
        ? `This deployment built no address for ${vendor} to send a person back to, so the connection was not begun rather than begun with nowhere to land. Set SUPABOTS_APP_URL to the address this deployment's pages are served from, and connecting an app will have a return leg.`
        : `The address ${vendor} would send a person back to is not a web address, so a consent granted there would end on ${vendor}'s own page with no way back here. Set SUPABOTS_APP_URL to this deployment's own origin including the scheme — https://openbot.example.com rather than openbot.example.com.`;
    this.name = "BrokerReturnUrlError";
  }
}

function webAddress(value: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  return parsed.protocol === "https:" || parsed.protocol === "http:"
    ? parsed
    : null;
}

export function brokerReturnUrl(
  returnUrl: string,
  provider: BrokerProvider,
): string {
  if (returnUrl.trim() === "") {
    throw new BrokerReturnUrlError(provider, "unbuilt");
  }
  const address = webAddress(returnUrl);
  if (address === null) {
    throw new BrokerReturnUrlError(provider, "not-a-web-page");
  }
  return address.href;
}

export type ProviderDecision =
  | { kind: "active"; provider: BrokerProvider }
  | { kind: "unconfigured" }
  | { kind: "ambiguous"; configured: BrokerProvider[] }
  | { kind: "misnamed"; named: BrokerProvider };

export const credential = (key: string | undefined): boolean =>
  key !== undefined && key.trim() !== "";

export function providerDecision(c: {
  composioApiKey?: string;
  arcadeApiKey?: string;
  brokerProvider?: BrokerProvider;
}): ProviderDecision {
  const configured: BrokerProvider[] = [];
  if (credential(c.composioApiKey)) configured.push("composio");
  if (credential(c.arcadeApiKey)) configured.push("arcade");
  const named = c.brokerProvider;
  if (named !== undefined) {
    return configured.includes(named)
      ? { kind: "active", provider: named }
      : { kind: "misnamed", named };
  }
  if (configured.length === 1) {
    return { kind: "active", provider: configured[0] as BrokerProvider };
  }
  return configured.length === 0
    ? { kind: "unconfigured" }
    : { kind: "ambiguous", configured };
}

export function activeProvider(c: {
  composioApiKey?: string;
  arcadeApiKey?: string;
  brokerProvider?: BrokerProvider;
}): BrokerProvider | null {
  const decision = providerDecision(c);
  return decision.kind === "active" ? decision.provider : null;
}

export function assertActivatable(
  candidate: BrokerProvider,
  otherProviderRows: number,
): void {
  const other = candidate === "arcade" ? "Composio" : "Arcade";
  const self = candidate === "arcade" ? "Arcade" : "Composio";
  if (!Number.isInteger(otherProviderRows) || otherProviderRows < 0) {
    throw new BrokerRefusalError(
      `${self} cannot be activated: the connections belonging to ${other} could not be counted. Keep both API keys set, check that the database is reachable, and start again; activating without that count could leave accounts nobody can revoke.`,
    );
  }
  if (otherProviderRows === 0) return;
  throw new BrokerRefusalError(
    `${self} cannot be activated while ${otherProviderRows} brokered connection${otherProviderRows === 1 ? "" : "s"} still belong${otherProviderRows === 1 ? "s" : ""} to ${other}. Keep ${other} active — its API key set and SUPABOTS_BROKER_PROVIDER=${other.toLowerCase()} — and end those connections first: each person disconnects their own on the connected-accounts page, an administrator disconnects a Shared app's account, or an administrator removes an app, which ends every account connected to it. There is no single action that ends them all. Switching providers by changing the environment would leave accounts nobody can revoke.`,
  );
}
