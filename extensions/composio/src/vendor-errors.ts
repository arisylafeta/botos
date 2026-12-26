import { itsAppPage } from "../../../server/src/edition";
import {
  BrokerAccountGoneError,
  BrokerAccountHeldError,
  BrokerRefusalError,
} from "../../../server/src/plugins/connector-types";
import type { AccountRef } from "../../../server/src/plugins/shared-accounts";
import { vendorSentence } from "./transport-schema";

export const VENDOR_SHAPE_REMEDY =
  "That is a change in what Composio answers rather than a setting an operator can correct, so upgrading this deployment's @composio/core is what fixes it.";

export function sent(value: unknown): string {
  if (value === undefined) return "nothing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "string") {
    if (value === "") return "an empty string";
    return value.trim() === "" ? "a string of blank space" : "a string";
  }
  if (typeof value === "object") return "an object";
  return `a ${typeof value}`;
}

const VENDOR_ENUM_NAME = /^[A-Za-z0-9_]{1,40}$/;

export function named(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return VENDOR_ENUM_NAME.test(text) ? `"${text}"` : sent(value);
}

export function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

export const whose = (account: AccountRef) =>
  account.holder === "deployment"
    ? "this deployment's shared account"
    : "this person";

const PAGE_CEILING = 200;

export type Listing = {
  noun: string;
  consequence: string;
};

export async function everyRowOf<Row>(
  listing: Listing,
  page: (
    cursor: string | undefined,
  ) => Promise<{ items: Row[]; nextCursor?: unknown }>,
  enough: (rows: Row[]) => boolean = () => false,
): Promise<Row[]> {
  const rows: Row[] = [];
  const followed = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const answered = await page(cursor);
    rows.push(...answered.items);
    if (enough(rows)) return rows;
    const next = answered.nextCursor;
    if (next === undefined || next === null) return rows;
    const follow = textOf(next);
    if (follow === null) {
      if (typeof next === "string") return rows;
      throw new BrokerRefusalError(
        `Composio sent ${sent(next)} where the cursor to the next page of ${listing.noun} belongs, so ${listing.consequence}: there are more of them than arrived and no cursor this deployment can ask for the rest with. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    if (followed.has(follow)) {
      throw new BrokerRefusalError(
        `Composio answered the same page of ${listing.noun} twice, so ${listing.consequence}: following its cursor did not advance, so the rest of them cannot be reached. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    followed.add(follow);
    if (followed.size >= PAGE_CEILING) {
      throw new BrokerRefusalError(
        `Composio has answered ${PAGE_CEILING} pages of ${listing.noun}, ${rows.length} rows in all, and is still offering another, so ${listing.consequence}: this deployment stops there rather than read on, because what is left cannot be told from a listing that never ends. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    cursor = follow;
  }
}

export async function pageOf<Row>(
  listing: Listing,
  ask: () => Promise<{ items?: unknown; next_cursor?: unknown } | null>,
): Promise<{ items: Row[]; nextCursor?: unknown }> {
  const answered = await ask();
  if (
    answered === null ||
    typeof answered !== "object" ||
    Array.isArray(answered)
  ) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(answered)} where a page of ${listing.noun} belongs, so ${listing.consequence}: what came back is not a listing at all. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  if (!Array.isArray(answered.items)) {
    throw new BrokerRefusalError(
      `Composio sent ${sent(answered.items)} where the rows of ${listing.noun} belong, so ${listing.consequence}: what came back is not a listing at all. ${VENDOR_SHAPE_REMEDY}`,
    );
  }
  return { items: answered.items as Row[], nextCursor: answered.next_cursor };
}

export function unreadableForm(
  was: unknown,
  where: string,
): BrokerRefusalError {
  return new BrokerRefusalError(
    `Composio sent ${sent(was)} where ${where} belongs, and this deployment reads that answer to draw the boxes a person types their credential into. An app that asks for nothing and an answer this deployment cannot read would be the same empty form, and submitting an empty form makes a connection carrying no credential at all that Composio accepts and the first tool call discovers — so no form was drawn. ${VENDOR_SHAPE_REMEDY}`,
  );
}

type VendorCall = { outcome: string; app: string | null };

function conditionOf(error: unknown): string | null {
  return textOf((error as { name?: unknown } | null | undefined)?.name);
}

function vendorRefusal(
  error: unknown,
  call: VendorCall,
): BrokerRefusalError | null {
  if (vendorSentence(error) !== null) return null;
  const app = call.app ?? "the app";
  const outcome = call.outcome;
  const refusal = (message: string): BrokerRefusalError =>
    new BrokerRefusalError(message, { cause: error });
  switch (conditionOf(error)) {
    case "ComposioMultipleConnectedAccountsError":
      return new BrokerAccountHeldError(
        `Composio answered that this person already holds a connected account for ${app}, so ${outcome}. That is a settled state at Composio and not a moment that passes, so asking for another link meets the same answer. It is an account this person is already connected through, whether or not this deployment has recorded it yet.`,
        { cause: error },
      );
    case "ComposioAclOnlyForSharedError":
      return refusal(
        `Composio refused account-sharing rules on an account that is not a shared one, so ${outcome}. This deployment attaches every account to one person and asks for no sharing, so the rules are on the authorization config rather than on anything sent from here: an operator changing how ${app} is shared in Composio's own dashboard is what clears it.`,
      );
    case "ComposioFailedToCreateConnectedAccountLink":
      return refusal(
        `Composio would not mint a connect link for ${app} and said nothing about why, so ${outcome}. Nobody was sent to a consent screen and no consent was spent. This deployment's key and its authorization config for the app were both read through successfully moments earlier, so neither of those is what to check; Composio's status page is.`,
      );
    case "ValidationError":
      return refusal(
        `This deployment's @composio/core refused the request or Composio's answer against its own schema, so ${outcome} — either before Composio was asked or after it had replied. Nothing an operator can set corrects that and the key is not what to check: upgrading this deployment's @composio/core is what fixes it.`,
      );
    case "ComposioRequestCancelledError":
      return refusal(
        `The request was cancelled before Composio answered, so ${outcome} as far as this deployment can tell — and how far it had got when the cancellation landed is exactly what it cannot tell. Nothing is wrong at Composio and nothing needs setting here; asking for it again is what settles which of the two it was.`,
      );
    case "ComposioConnectedAccountNotFoundError":
      return new BrokerAccountGoneError(
        `Composio holds no connected account for this person and ${app}, so ${outcome}. A grant withdrawn at the provider and an account removed in Composio's own dashboard both read exactly like this, and a retry reaches neither: connecting ${app} again on this deployment's Connected accounts page is what restores it.`,
        { cause: error },
      );
    case "ComposioToolNotFoundError":
      return refusal(
        `Composio would not hand that action over at the version this deployment recorded for it, so ${outcome}. This deployment's @composio/core reports an action Composio has withdrawn and a request for one that failed — a timeout, a dropped connection, a 500, a refused key — under one condition and says nothing that tells the two apart, so neither can this deployment. Refreshing ${app}'s tools on ${itsAppPage()} records what Composio publishes now, which settles it where the action is gone; where every action of every app is failing the same way, it is the request rather than the action, and Composio's status page is where that shows.`,
      );
    case "ComposioToolVersionRequiredError":
      return refusal(
        `Composio refuses a call whose toolkit version is "latest", and that is the version travelling with this one, so ${outcome}. A dated version is recorded when an app's actions are listed, so refreshing ${app}'s tools on ${itsAppPage()} replaces "latest" with a version Composio will accept.`,
      );
    case "TypeError": {
      const about = call.app === null ? "" : ` for ${call.app}`;
      return refusal(
        `Composio's answer${about} was a shape this deployment's @composio/core could not read, so ${outcome}. The failure was raised inside the vendor's own package as it read the reply, so the request went out and Composio answered it: neither the key nor anything on this deployment's pages is what to check. ${VENDOR_SHAPE_REMEDY}`,
      );
    }
    default:
      return null;
  }
}

export async function askVendor<T>(
  call: VendorCall,
  ask: () => Promise<T>,
): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    const refusal = vendorRefusal(error, call);
    if (refusal !== null) throw refusal;
    throw error;
  }
}

export function everyRefusal(refused: unknown[]): unknown {
  if (refused.length === 1) return refused[0];
  return new AggregateError(
    refused,
    `Composio refused ${refused.length} of the requests this call made.`,
  );
}
