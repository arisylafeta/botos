import type { CatalogueEntry } from "./catalogue";
import {
  type BrokerProvider,
  schemeKind,
  type TransportKind,
} from "./connector-types";

export type { BrokerProvider };

export type CredentialSource =
  | "deployment-token"
  | "person-oauth"
  | "person-entra"
  | "brokered"
  | "none";

export type ServerAccess = {
  transport: TransportKind;
  credential: CredentialSource;
  reachedAs: "person" | "deployment";
  ownCredential: boolean;
  toolkit: string | null;
};

const CREDENTIAL_BY_AUTH: Record<
  CatalogueEntry["auth"]["kind"],
  CredentialSource
> = {
  none: "none",
  "deployment-bearer": "deployment-token",
  "user-oauth": "person-oauth",
  builtin: "none",
};

const REACHED_AS_BY_AUTH: Record<
  CatalogueEntry["auth"]["kind"],
  ServerAccess["reachedAs"]
> = {
  none: "deployment",
  "deployment-bearer": "deployment",
  "user-oauth": "person",
  builtin: "person",
};

const OWN_CREDENTIAL_BY_AUTH: Record<CatalogueEntry["auth"]["kind"], boolean> =
  {
    none: false,
    "deployment-bearer": false,
    "user-oauth": true,
    builtin: false,
  };

export abstract class ServerUnresolvableError extends Error {}

export class ServerRowAmbiguousError extends ServerUnresolvableError {
  constructor(message: string) {
    super(message);
    this.name = "ServerRowAmbiguousError";
  }
}

export class CatalogueTransportUnroutableError extends ServerUnresolvableError {
  constructor(message: string) {
    super(message);
    this.name = "CatalogueTransportUnroutableError";
  }
}

function isBrokerTransport(kind: TransportKind): boolean {
  return brokeredProvenance(kind);
}

export function brokeredProvenance(p: string): p is BrokerProvider {
  return p === "composio" || p === "arcade";
}

export const BROKERED_PROFILE: Record<
  BrokerProvider,
  { scheme: string; idPrefix: string; vendor: string; envVar: string }
> = {
  composio: {
    scheme: "composio://",
    idPrefix: "composio-",
    vendor: "Composio",
    envVar: "COMPOSIO_API_KEY",
  },
  arcade: {
    scheme: "arcade://",
    idPrefix: "arcade-",
    vendor: "Arcade",
    envVar: "ARCADE_API_KEY",
  },
};

const TOOLKIT_SLUG = /^[A-Za-z0-9_-]+$/;

function parsePrefixedToolkit(prefix: string, url: string): string | null {
  if (!url.startsWith(prefix)) return null;
  const slug = url.slice(prefix.length).trim().replace(/\/+$/, "");
  return TOOLKIT_SLUG.test(slug) ? slug : null;
}

const TOOLKIT_OF: Record<BrokerProvider, (url: string) => string | null> = {
  composio: (url) =>
    parsePrefixedToolkit(BROKERED_PROFILE.composio.scheme, url),
  arcade: (url) => parsePrefixedToolkit(BROKERED_PROFILE.arcade.scheme, url),
};

export function toolkitOfFor(
  provider: BrokerProvider,
  url: string,
): string | null {
  return TOOLKIT_OF[provider](url);
}

export function accessFor(
  row: {
    provenance: string;
    url: string;
    authScheme: string | null;
    accountMode?: string | null;
    entraScope?: string | null;
    oauth?: unknown;
  },
  entry: CatalogueEntry | null,
): ServerAccess {
  if (entry && brokeredProvenance(row.provenance)) {
    throw new ServerRowAmbiguousError(
      `${entry.key} is a server this deployment ships an entry for, and a row with that id says its provenance is ${row.provenance}. Nothing can tell an edited column from a brokered app that took the name, so this row is not resolved at all: rename it, or correct its provenance.`,
    );
  }

  if (entry) {
    if (isBrokerTransport(entry.transport ?? "mcp")) {
      throw new CatalogueTransportUnroutableError(
        `${entry.key} is a catalogue entry declaring the ${entry.transport ?? "mcp"} transport, which is a broker's and is reached from a row's provenance and the app slug in its url — neither of which an entry has. There is no app to broker to and no connection to check, so this entry is not resolved at all: give it the transport it is actually reached over.`,
      );
    }
    return {
      transport: entry.transport ?? "mcp",
      credential: CREDENTIAL_BY_AUTH[entry.auth.kind],
      reachedAs: REACHED_AS_BY_AUTH[entry.auth.kind],
      ownCredential: OWN_CREDENTIAL_BY_AUTH[entry.auth.kind],
      toolkit: null,
    };
  }

  if (brokeredProvenance(row.provenance)) {
    const provider = row.provenance;
    const reachedAs =
      schemeKind(row.authScheme) === "none" || row.accountMode === "shared"
        ? "deployment"
        : "person";
    return {
      transport: provider,
      credential: "brokered",
      reachedAs,
      ownCredential: reachedAs === "person",
      toolkit: TOOLKIT_OF[provider](row.url),
    };
  }

  if (row.oauth) {
    return {
      transport: "mcp",
      credential: "person-oauth",
      reachedAs: "person",
      ownCredential: true,
      toolkit: null,
    };
  }

  if (row.entraScope) {
    return {
      transport: "mcp",
      credential: "person-entra",
      reachedAs: "person",
      ownCredential: true,
      toolkit: null,
    };
  }

  return {
    transport: "mcp",
    credential: "deployment-token",
    reachedAs: "deployment",
    ownCredential: false,
    toolkit: null,
  };
}
