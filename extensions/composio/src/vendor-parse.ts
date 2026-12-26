import { displayName } from "../../../server/src/plugins/app-names";
import type {
  BrokerApp,
  BrokerConnection,
} from "../../../server/src/plugins/broker";
import {
  BrokerRefusalError,
  type FieldScheme,
  flagOf,
  isFieldScheme,
} from "../../../server/src/plugins/connector-types";
import {
  DEPLOYMENT_CLIENT_SCHEME,
  deploymentClientOf,
  deploymentClientVariables,
} from "../../../server/src/plugins/deployment-clients";
import type { ComposioAction } from "./transport";
import { sent, textOf, VENDOR_SHAPE_REMEDY } from "./vendor-errors";

export type VendorTool = {
  slug: string;
  description?: unknown;
  inputParameters?: unknown;
  tags?: string[];
  version?: unknown;
  toolkit?: { slug: string };
};

export type VendorToolRow = {
  slug?: unknown;
  description?: unknown;
  input_parameters?: unknown;
  tags?: string[];
  version?: unknown;
};

export type VendorToolkit = {
  slug?: unknown;
  name?: unknown;
  meta?: unknown;
  no_auth?: unknown;
  auth_schemes?: unknown;
  composio_managed_auth_schemes?: unknown;
};

export type VendorToolkitDetail = {
  auth_config_details?: unknown;
  auth_guide_url?: unknown;
};

export type VendorAuthConfig = {
  id?: unknown;
  name?: unknown;
  status?: unknown;
  scopes?: unknown;
};

export type AccountRow = {
  id?: unknown;
  data?: unknown;
  authConfig?: unknown;
};

export type VendorAccountStatus =
  | "INITIALIZING"
  | "INITIATED"
  | "ACTIVE"
  | "FAILED"
  | "EXPIRED"
  | "INACTIVE"
  | "REVOKED";

export type CheckedAuthConfig = {
  id: string;
  name: string;
  status: unknown;
  scopes: string[];
};

export function configIdOf(row: AccountRow): string | null {
  const config = row.authConfig;
  if (!config || typeof config !== "object") return null;
  return textOf((config as { id?: unknown }).id);
}

const FIELD_SCHEME_ORDER: Record<FieldScheme, number> = {
  API_KEY: 0,
  BEARER_TOKEN: 1,
  BASIC: 2,
  BASIC_WITH_JWT: 3,
  S2S_OAUTH2: 4,
};

const REDIRECTING_SCHEMES = ["OAUTH2", "OAUTH1"];
const NO_AUTH_SCHEME = "NO_AUTH";

function labelsOf(value: unknown, where: string): string[] {
  const listed = value ?? [];
  if (!Array.isArray(listed)) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(value)} where ${where} belong. This deployment reads that list to decide which flow the app gets, and an app that publishes no scheme at all is ordinary and shows as one nothing here can connect — so a list that is not a list would show as that same app, missing from the picker for a reason nobody could act on. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  return listed.map((entry: unknown, index: number) => {
    const scheme = textOf(entry);
    if (scheme === null) {
      throw new BrokerRefusalError(
        `Composio sent ${sent(entry)} where scheme ${index + 1} of ${where} belongs, and a scheme is the word this deployment matches against the flows it knows how to run. Leaving out the ones that are not words makes a shorter list, which reads exactly like a shorter list the app published. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    return scheme;
  });
}

export function connectionOf(row: VendorToolkit): BrokerConnection {
  const at = textOf(row.slug) ?? "this app";
  const offered = labelsOf(
    row.auth_schemes,
    `the authentication schemes ${at} offers`,
  );
  const managed = labelsOf(
    row.composio_managed_auth_schemes,
    `the authentication schemes Composio holds ${at}'s own credentials for`,
  );
  const flagged = flagOf(row.no_auth, false);
  if (flagged === null) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(row.no_auth)} where its flag saying whether ${at} needs authenticating at all belongs, and that one field decides the whole of the flow: an app flagged this way is one Composio REFUSES an authorization config for, whatever else it publishes beside the flag. A value this deployment cannot read is not the app's silence on the question, so it is not read as one. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  if (flagged || offered.includes(NO_AUTH_SCHEME)) return { kind: "no-auth" };
  if (managed.some((scheme) => REDIRECTING_SCHEMES.includes(scheme))) {
    return { kind: "consent" };
  }
  if (offered.includes("DCR_OAUTH")) return { kind: "self-registering" };
  const heldClient = deploymentClientOf(at) !== null;
  const field = offered
    .filter((scheme) => isFieldScheme(scheme))
    .filter((scheme) => scheme !== DEPLOYMENT_CLIENT_SCHEME || heldClient)
    .sort(
      (left, right) => FIELD_SCHEME_ORDER[left] - FIELD_SCHEME_ORDER[right],
    )[0];
  if (field) return { kind: "fields", authScheme: field };
  const published = [...new Set([...offered, ...managed])];
  if (offered.includes(DEPLOYMENT_CLIENT_SCHEME)) {
    const { id, secret } = deploymentClientVariables(at);
    return {
      kind: "unsupported",
      reason: `${published.join(", ")} needs an OAuth application registered by whoever runs this deployment, and this deployment holds no client for ${at}. Set ${id} and ${secret} on this deployment to connect it with a server-to-server grant.`,
    };
  }
  return {
    kind: "unsupported",
    reason: published.length
      ? `${published.join(", ")} needs an OAuth application registered by whoever runs this deployment, and this deployment holds no place to put its own OAuth client for a brokered app.`
      : "Composio published no authentication scheme for this app, so there is no flow this deployment could run, and its own OAuth client is not something this deployment can register.",
  };
}

export function appOf(row: VendorToolkit, position: number): BrokerApp {
  const at = `row ${position + 1} of Composio's app catalogue`;
  if (typeof row !== "object" || row === null || Array.isArray(row)) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(row)} where ${at} belongs, and a catalogue row is an object carrying an app's slug and name. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const slug = textOf(row.slug);
  if (slug === null) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(row.slug)} where the slug of ${at} belongs. The slug is the only name this deployment has for an app — it is what enabling one records and what every later call names — so the directory was not shown, rather than shown with an app nothing could be done with. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const name = textOf(row.name);
  if (name === null) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(row.name)} where the name of ${at} belongs, and ${slug} is a slug rather than a title, so there is nothing to show an administrator choosing between apps. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const rawMeta = row.meta;
  if (
    typeof rawMeta !== "object" ||
    rawMeta === null ||
    Array.isArray(rawMeta)
  ) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(row.meta)} where ${slug}'s description, logo, categories and action count belong. Every one of those is a thing an app is allowed to publish none of, so a row whose metadata is not readable at all would show as a real app that publishes nothing rather than as the answer this deployment could not read. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const meta = rawMeta as {
    description?: unknown;
    logo?: unknown;
    categories?: unknown;
    tools_count?: unknown;
  };
  const description = meta.description ?? "";
  if (typeof description !== "string") {
    throw new BrokerRefusalError(
      `Composio sent ${sent(meta.description)} where ${slug}'s description belongs. An app that publishes none is ordinary and reads as a gap on the page; an app whose description is not text is an answer this deployment cannot show. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const logo = meta.logo ?? null;
  if (typeof logo !== "string" && logo !== null) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(meta.logo)} where ${slug}'s logo belongs, and this deployment puts that value in an image address. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const listed = meta.categories ?? [];
  if (!Array.isArray(listed)) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(meta.categories)} where ${slug}'s categories belong, and the catalogue shows an app's categories as the words a person chooses by. An app in no category is ordinary; a list of them that is not a list is an answer this deployment cannot show. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const categories = listed.map((entry: unknown, index: number) => {
    const pos = `${slug}'s category ${index + 1}`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new BrokerRefusalError(
        `Composio sent ${sent(entry)} where ${pos} belongs, and a category is an object carrying the word a person picks an app by. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    const label = textOf((entry as { name?: unknown }).name);
    if (label === null) {
      throw new BrokerRefusalError(
        `Composio sent ${sent((entry as { name?: unknown }).name)} where the name of ${pos} belongs. The catalogue shows an app's categories as the words a person chooses by, so a category with no name is a blank one of those. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    return label;
  });
  const actionCount = meta.tools_count ?? 0;
  if (typeof actionCount !== "number" || !Number.isFinite(actionCount)) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(meta.tools_count)} where ${slug}'s action count belongs. The count is shown BEFORE anybody enables an app, because it is the difference between a small addition and a rewrite of what a model sees, so a figure derived from a value that is not a number is the one number here nobody would think to question. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  return {
    slug,
    name: displayName(slug, name),
    description,
    logo,
    categories,
    actionCount,
    classifiedCount: null,
    permissionCount: null,
    scopedActionCount: null,
    connection: connectionOf(row),
  };
}

function scopesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    const name = textOf(entry);
    if (name !== null) names.push(name);
  }
  return names;
}

export function statusOf(config: CheckedAuthConfig): string | null {
  return textOf(config.status);
}

export function readableConfigs(
  rows: VendorAuthConfig[],
  toolkit: string,
): { configs: CheckedAuthConfig[]; unreadable: BrokerRefusalError[] } {
  const settled: (CheckedAuthConfig | BrokerRefusalError)[] = [];
  const slotOf = new Map<string, number>();
  rows.forEach((row, position) => {
    const at = `row ${position + 1} of Composio's authorization configs for ${toolkit}`;
    const id = textOf(row.id);
    if (id === null) {
      settled.push(
        new BrokerRefusalError(
          `Composio sent ${sent(row.id)} where the id of ${at} belongs, and the id is the whole of what a deletion names. Nothing was sent for that row, because a delete without one asks Composio to remove whatever it cares to while this deployment records that the app was withdrawn. ${VENDOR_SHAPE_REMEDY}`,
        ),
      );
      return;
    }
    const slot = slotOf.get(id);
    if (slot !== undefined && !(settled[slot] instanceof BrokerRefusalError)) {
      return;
    }
    const name = textOf(row.name);
    if (name === null) {
      if (slot === undefined) {
        slotOf.set(id, settled.length);
        settled.push(
          new BrokerRefusalError(
            `Composio sent ${sent(row.name)} where the name of ${at} belongs, and the name is the only thing that says whether this deployment made a config or an operator built it by hand in Composio's dashboard. Neither guess is safe: one splits this app's connections across two configs, and the other deletes a config nobody here chose along with every account connected against it. ${VENDOR_SHAPE_REMEDY}`,
          ),
        );
      }
      return;
    }
    const config: CheckedAuthConfig = {
      id,
      name,
      status: row.status,
      scopes: scopesOf(row.scopes),
    };
    if (slot === undefined) {
      slotOf.set(id, settled.length);
      settled.push(config);
      return;
    }
    settled[slot] = config;
  });
  const configs: CheckedAuthConfig[] = [];
  const unreadable: BrokerRefusalError[] = [];
  for (const verdict of settled) {
    if (verdict instanceof BrokerRefusalError) unreadable.push(verdict);
    else configs.push(verdict);
  }
  return { configs, unreadable };
}

export function withdrawableAccounts(
  rows: { id?: unknown }[],
  toolkit: string,
): { ids: string[]; nameless: BrokerRefusalError[] } {
  const ids: string[] = [];
  const alreadyNamed = new Set<string>();
  const nameless: BrokerRefusalError[] = [];
  rows.forEach((row, position) => {
    const id = textOf(row.id);
    if (id === null) {
      nameless.push(
        new BrokerRefusalError(
          `Composio sent ${sent(row.id)} where the id of row ${position + 1} of its ${toolkit} accounts for this person belongs, and the id is the whole of what a withdrawal names. Nothing was sent for that account, because a delete without one is a request this deployment cannot describe, after which the audit trail would record that this person's access had ended while their grant stood. ${VENDOR_SHAPE_REMEDY}`,
        ),
      );
      return;
    }
    if (alreadyNamed.has(id)) return;
    alreadyNamed.add(id);
    ids.push(id);
  });
  return { ids, nameless };
}

export function withdrawalDeclined(
  answer: unknown,
  toolkit: string,
): BrokerRefusalError | null {
  if (answer === null || answer === undefined) return null;
  if (typeof answer !== "object" || Array.isArray(answer)) {
    return new BrokerRefusalError(
      `Composio sent ${sent(answer)} where its reply to the withdrawal of one of this person's ${toolkit} accounts belongs, so there is no field in it saying whether the account was deleted at all. This deployment cannot tell a withdrawal that happened from one that did not, so the account is reported as still standing rather than counted as ended. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const verdict = (answer as { success?: unknown }).success;
  if (verdict === true) return null;
  if (verdict === false) {
    return new BrokerRefusalError(
      `Composio answered the withdrawal of one of this person's ${toolkit} accounts with success: false, so it did not delete the account and started no revocation of the grant behind it. Nothing was asked of the provider for that account, whatever this deployment would otherwise have recorded. Disconnecting again asks Composio for it a second time.`,
    );
  }
  return new BrokerRefusalError(
    `Composio sent ${sent(verdict)} where its verdict on the withdrawal of one of this person's ${toolkit} accounts belongs, and that field is the only thing in the reply that says whether the account was deleted at all. This deployment cannot tell a withdrawal that happened from one that did not, so the account is reported as still standing rather than counted as ended. ${VENDOR_SHAPE_REMEDY}`,
  );
}

export function actionOf(
  row: VendorToolRow,
  position: number,
  toolkit: string,
): ComposioAction {
  const at = `row ${position + 1} of Composio's action list for ${toolkit}`;
  if (typeof row !== "object" || row === null || Array.isArray(row)) {
    throw new Error(
      `Composio sent ${sent(row)} where ${at} belongs, and an action is an object carrying the name a call to it uses, so the list was not refreshed and the tools already held are untouched. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const slug = textOf(row.slug);
  if (slug === null) {
    throw new Error(
      `Composio sent ${sent(row.slug)} where the slug of ${at} belongs, and the slug is what calling the action names, so the list was not refreshed and the tools already held are untouched. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const description = row.description ?? undefined;
  if (description !== undefined && typeof description !== "string") {
    throw new Error(
      `Composio sent ${sent(description)} where the description of ${at} belongs, and that value is written into this app's tools and read back as text, so the list was not refreshed and the tools already held are untouched. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const inputParameters = row.input_parameters ?? undefined;
  if (
    inputParameters !== undefined &&
    (typeof inputParameters !== "object" || Array.isArray(inputParameters))
  ) {
    throw new Error(
      `Composio sent ${sent(inputParameters)} where the input schema of ${at} belongs, and this deployment stores that value as the action's schema and shows it to a model as Composio's own. An action offered with a schema that is not one is a call nothing can get right, so the list was not refreshed and the tools already held are untouched. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  const version = row.version ?? undefined;
  if (version !== undefined && typeof version !== "string") {
    throw new Error(
      `Composio sent ${sent(version)} where the version of ${at} belongs, and the version is what a later call to this action asks Composio for, so the list was not refreshed and the tools already held are untouched. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  return {
    slug,
    description,
    inputParameters: inputParameters as Record<string, unknown> | undefined,
    tags: row.tags,
    version,
  };
}
