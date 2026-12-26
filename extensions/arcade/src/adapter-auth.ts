import { BrokerRefusalError } from "../../../server/src/plugins/connector-types";
import {
  CATALOGUE_CONCURRENCY,
  CATALOGUE_MAX_PAGES,
  CATALOGUE_PAGE_SIZE,
  pagedItems,
  requireBody,
  textOf,
  vendorCall,
} from "./adapter-paging";
import { authorizationRequirementOf, requiredScopesOf } from "./classify";
import type { ArcadeClientLike } from "./sdk";

export const FIELDS_REFUSAL =
  "Arcade has no per-person field entry: what it asks for is a deployment-wide secret (admin.secrets, e.g. GITHUB_SERVER_URL) that an operator sets once for everybody, so a form asking a person to type one would collect a value that is not theirs and share it with everyone. Set it in the Arcade dashboard instead.";

export const MINT_AWAITS_CONSENT_STATUSES = new Set(["not_started", "pending"]);

type WholeAppRequirement = {
  id?: string;
  provider_id?: string;
  provider_type?: string;
  oauth2: { scopes: string[] };
};

type RequirementNames = Omit<WholeAppRequirement, "oauth2">;

const requirementName = (value: unknown): string | undefined | null =>
  value === undefined || value === null ? undefined : (textOf(value) ?? null);

const moreThanOneRequirement = (toolkit: string) =>
  new BrokerRefusalError(
    `${toolkit}'s actions sign in to more than one account, so they can't all be connected at once. Authorize the actions you want in Connections.`,
  );

const unreadableRequirement = (toolkit: string) =>
  new BrokerRefusalError(
    `Supabots couldn't read what one of ${toolkit}'s actions asks for, so ${toolkit} can't be connected all at once. Nothing was asked of your account. Authorize the actions you want in Connections.`,
  );

function mergedRequirement(
  held: RequirementNames | undefined,
  next: RequirementNames,
): RequirementNames | null {
  if (!held) return next;
  const merged: RequirementNames = { ...held };
  for (const field of ["id", "provider_id", "provider_type"] as const) {
    const value = next[field];
    if (value === undefined) continue;
    if (merged[field] !== undefined && merged[field] !== value) return null;
    merged[field] = value;
  }
  return merged;
}

async function wholeAppRequirementOf(
  client: ArcadeClientLike,
  toolkit: string,
): Promise<WholeAppRequirement> {
  const named = new Map<string, RequirementNames>();
  const scopes = new Set<string>();
  for await (const item of pagedItems({
    pageSize: CATALOGUE_PAGE_SIZE,
    maxPages: CATALOGUE_MAX_PAGES,
    concurrency: CATALOGUE_CONCURRENCY,
    page: (offset) =>
      vendorCall(`the action listing for ${toolkit}`, () =>
        client.tools.list({ toolkit, limit: CATALOGUE_PAGE_SIZE, offset }),
      ),
    malformed: `Arcade did not answer with an action list for ${toolkit}, so what connecting it asks for could not be read.`,
    unending: `Arcade's action list for ${toolkit} never ended after ${CATALOGUE_MAX_PAGES} pages, so what connecting it asks for is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} actions for ${toolkit}, so what connecting it asks for could not be read in full.`,
    unreadableTotal: (shown) =>
      `Arcade reported the action list for ${toolkit} with a total_count of ${shown}, which is not a count, so whether what connecting it asks for was read in full is not known.`,
  })) {
    const read = authorizationRequirementOf(item);
    if (read.kind === "none") continue;
    if (read.kind === "unreadable") throw unreadableRequirement(toolkit);
    const id = requirementName(read.authorization.id);
    const providerId = requirementName(read.authorization.provider_id);
    const providerType = requirementName(read.authorization.provider_type);
    if (id === null || providerId === null || providerType === null) {
      throw unreadableRequirement(toolkit);
    }
    const asked = requiredScopesOf(item);
    if (asked.kind === "unreadable") throw unreadableRequirement(toolkit);
    for (const scope of asked.scopes) scopes.add(scope);
    const instance = id
      ? JSON.stringify(["id", id])
      : JSON.stringify(["provider", providerId ?? ""]);
    const merged = mergedRequirement(named.get(instance), {
      ...(id ? { id } : {}),
      ...(providerId ? { provider_id: providerId } : {}),
      ...(providerType ? { provider_type: providerType } : {}),
    });
    if (merged === null) throw moreThanOneRequirement(toolkit);
    named.set(instance, merged);
  }
  if (named.size === 0) {
    throw new BrokerRefusalError(
      `${toolkit} doesn't ask for any account, so there's nothing to connect. Bots that can use it already work.`,
    );
  }
  if (named.size > 1) throw moreThanOneRequirement(toolkit);
  const [requirement] = named.values();
  if (!requirement?.id && !requirement?.provider_id) {
    throw unreadableRequirement(toolkit);
  }
  return { ...requirement, oauth2: { scopes: [...scopes].sort() } };
}

export async function authorizeWholeApp(
  client: ArcadeClientLike,
  vendorUserId: string,
  toolkit: string,
) {
  let requirement: WholeAppRequirement;
  try {
    requirement = await wholeAppRequirementOf(client, toolkit);
  } catch (error) {
    if (error instanceof BrokerRefusalError) throw error;
    throw new BrokerRefusalError(
      `Couldn't read what connecting ${toolkit} asks for, so nothing was started. Try again in a moment.`,
      { cause: error },
    );
  }
  return vendorCall(`the authorization for ${toolkit}`, () =>
    client.auth.authorize({
      auth_requirement: requirement,
      user_id: vendorUserId,
    }),
  );
}

const VERIFIER_SETTINGS_PATH = "/v1/admin/settings/session_verification";

type VerifierSettings = {
  verifier_url?: unknown;
  unsafe_skip_verification?: unknown;
};

const verifierNames = (settings: VerifierSettings, address: string) =>
  settings.verifier_url === address &&
  settings.unsafe_skip_verification !== true;

const verifierUnreadable = (subject: string, cause: unknown) =>
  new BrokerRefusalError(
    `Couldn't start connecting ${subject}. Supabots couldn't check where Arcade sends you back after you sign in. Try again, or ask an admin if it keeps happening.`,
    { cause },
  );

const verifierElsewhere = (subject: string, address: string) =>
  new BrokerRefusalError(
    `Couldn't start connecting ${subject}. Arcade would send you back somewhere else after you sign in. Ask an admin to set the custom verifier in Arcade's dashboard to ${address}`,
  );

const verifierNotTaken = (subject: string, address: string, cause: unknown) =>
  new BrokerRefusalError(
    `Couldn't start connecting ${subject}. Supabots couldn't set Arcade to send you back here after you sign in. Set the custom verifier in Arcade's dashboard to ${address}`,
    { cause },
  );

export async function ensureVerifierNamesHere(
  client: ArcadeClientLike,
  { address, repoint }: { address: string; repoint: boolean },
  subject: string,
): Promise<void> {
  let before: VerifierSettings;
  try {
    before = requireBody(
      "the user verifier setting",
      await vendorCall("reading the user verifier setting", () =>
        client.get<VerifierSettings>(VERIFIER_SETTINGS_PATH),
      ),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "arcade-verifier-unread",
        verifierUrl: address,
        note: "Arcade's user verifier setting could not be read, so no consent was started. Check that ARCADE_API_KEY is a project key that can use Arcade's admin API.",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    throw verifierUnreadable(subject, error);
  }
  if (verifierNames(before, address)) return;
  const was =
    typeof before.verifier_url === "string" ? before.verifier_url : null;
  if (!repoint) {
    console.error(
      JSON.stringify({
        type: "arcade-verifier-elsewhere",
        verifierUrl: address,
        was,
        note: "This deployment signs people in, so it treats its Arcade project as shared and does not change the project's user verifier. It names somewhere else, so no consent was started. Set the custom verifier to verifierUrl in Arcade's dashboard (Auth, Settings) if this deployment is the one that project serves.",
      }),
    );
    throw verifierElsewhere(subject, address);
  }
  let after: VerifierSettings;
  try {
    await vendorCall("setting the user verifier", () =>
      client.put<VerifierSettings>(VERIFIER_SETTINGS_PATH, {
        body: { verifier_url: address, unsafe_skip_verification: false },
      }),
    );
    after = requireBody(
      "the user verifier setting",
      await vendorCall("reading the user verifier setting back", () =>
        client.get<VerifierSettings>(VERIFIER_SETTINGS_PATH),
      ),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "arcade-verifier-not-pointed",
        verifierUrl: address,
        was,
        note: "Arcade's user verifier could not be set, so no consent was started. Check that ARCADE_API_KEY is a project key that can use Arcade's admin API, or set the custom verifier to verifierUrl in Arcade's dashboard (Auth, Settings).",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    throw verifierNotTaken(subject, address, error);
  }
  if (!verifierNames(after, address)) {
    console.error(
      JSON.stringify({
        type: "arcade-verifier-not-pointed",
        verifierUrl: address,
        was,
        note: "Arcade accepted the user verifier setting but reads back a different one, so no consent was started. Set the custom verifier to verifierUrl in Arcade's dashboard (Auth, Settings), and check the project is not set to skip verification.",
      }),
    );
    throw verifierNotTaken(subject, address, null);
  }
  console.info(
    JSON.stringify({
      type: "arcade-verifier-pointed",
      verifierUrl: address,
      was,
      note: "Arcade's user verifier now names this deployment, so a consent started here comes back here. Another single-user install on the same key that named it before points it back at itself on its next connect.",
    }),
  );
}
