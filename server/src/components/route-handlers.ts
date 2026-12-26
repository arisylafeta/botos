import type { Context } from "hono";
import type { BotAccessCheck } from "../agents/profile-policy";
import type { AuditInitiator, AuditStore } from "../audit";
import { DEPLOYMENT_INITIATOR, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { currentEdition } from "../edition";
import { dataFunction, functionRefusal } from "./functions";
import {
  COMPONENT_DATA_FUNCTIONS,
  HEADLESS_COMPONENTS,
} from "./headless-schemas";
import type { CatalogueEntry, ComponentStore } from "./store-types";

/**
 * The local development actor, which is not a row in `users`.
 * Writing its id into the audit foreign key would fail the constraint and lose the row.
 */
const DEV_ACTOR_EMAIL = "dev@openbot.local";

/** Who a component's data grant names when OpenBot Personal gave it, not a person. */
export const PERSONAL_GRANTED_BY = "openbot:personal-defaults";

export type ComponentRouteContext = Context<{ Variables: AppVariables }>;

export type ComponentAuditFn = (
  context: { var: AppVariables },
  eventType: Parameters<typeof recordAuditEvent>[1]["eventType"],
  targetId: string,
  payload: Record<string, unknown>,
  initiator?: AuditInitiator,
) => Promise<void>;

export const isObjectRecord = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  isObjectRecord(value) && Object.getPrototypeOf(value) === Object.prototype;

export async function readJsonBody(
  context: ComponentRouteContext,
): Promise<Record<string, unknown> | null> {
  const raw: unknown = await context.req.json().catch(() => null);
  return isObjectRecord(raw) ? raw : null;
}

export function createComponentAuditor(
  auditStore: AuditStore | undefined,
): ComponentAuditFn {
  return async (context, eventType, targetId, payload, initiator) => {
    if (!auditStore) return;
    const actor = context.var.actor;
    await recordAuditEvent(auditStore, {
      eventType,
      targetType: "component",
      targetId,
      ...(initiator ? { initiator } : {}),
      ...(actor?.id && actor.email !== DEV_ACTOR_EMAIL
        ? { actorUserId: actor.id }
        : {}),
      payload: { actor: actor?.email ?? "unknown", ...payload },
    });
  };
}

const nonBlank = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function parseCatalogueEntries(
  entries: unknown[],
): { ok: true; valid: CatalogueEntry[] } | { ok: false; error: string } {
  const valid: CatalogueEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    const error = `Component at index ${index} needs a name, a title, a kind and a description.`;
    if (!isObjectRecord(entry)) return { ok: false, error };
    const name = nonBlank(entry.name);
    const title = nonBlank(entry.title);
    const kind = nonBlank(entry.kind);
    const description = nonBlank(entry.description);
    if (!name || !title || !kind || !description) return { ok: false, error };
    // Trimmed so padded names never create a second ungranted component beside the canonical name.
    valid.push({ name, title, kind, description });
  }
  return { ok: true, valid };
}

export async function handlePutCatalogue(
  context: ComponentRouteContext,
  deps: { store: ComponentStore; audit: ComponentAuditFn },
) {
  const { store, audit } = deps;
  const body = await readJsonBody(context);
  const entries = Array.isArray(body?.components) ? body.components : null;
  if (!entries) {
    return context.json({ error: "A list of components is required." }, 400);
  }

  const parsed = parseCatalogueEntries(entries);
  if (!parsed.ok) return context.json({ error: parsed.error }, 400);

  const { added } = await store.syncCatalogue(parsed.valid);
  for (const name of added) {
    await audit(
      context,
      "component.published",
      name,
      { note: "First seen in a build, published and available to every Bot." },
      DEPLOYMENT_INITIATOR,
    );
  }
  const refreshed = await store.followBuild(
    HEADLESS_COMPONENTS.map(({ name, title, buildDescription }) => ({
      name,
      title,
      description: buildDescription,
    })),
  );
  for (const name of refreshed) {
    await audit(
      context,
      "component.description_updated",
      name,
      {
        note: "Its description follows this version of Supabots. Nobody had edited it here.",
      },
      DEPLOYMENT_INITIATOR,
    );
  }
  if (currentEdition() === "personal") {
    for (const { name } of parsed.valid) {
      const given = await store.grantFunctions(
        name,
        COMPONENT_DATA_FUNCTIONS.get(name) ?? [],
        PERSONAL_GRANTED_BY,
      );
      if (given.length > 0) {
        await audit(
          context,
          "component.function_granted",
          name,
          {
            functions: given,
            note: "Given by Supabots Personal, where everything it reads is yours.",
          },
          DEPLOYMENT_INITIATOR,
        );
      }
    }
  }
  return context.json({ added });
}

export async function handlePostDecision(
  context: ComponentRouteContext,
  name: string,
  deps: {
    store: ComponentStore;
    audit: ComponentAuditFn;
    canUseBot: BotAccessCheck;
  },
) {
  const { store, audit, canUseBot } = deps;
  const body = await readJsonBody(context);
  const agentId = nonBlank(body?.agentId);
  if (!agentId) return context.json({ error: "The Bot is required." }, 400);
  if (!(await canUseBot(context.var.actor, agentId))) {
    return context.json({ error: "There is no such Bot." }, 404);
  }

  const rawFunctions = body?.functions;
  if (
    rawFunctions !== undefined &&
    (!Array.isArray(rawFunctions) ||
      rawFunctions.some((entry) => !nonBlank(entry)))
  ) {
    return context.json(
      { error: "Functions must be a list of function names." },
      400,
    );
  }
  const functions = Array.isArray(rawFunctions)
    ? rawFunctions.filter((entry): entry is string => typeof entry === "string")
    : [];

  const decision = await store.decide(name, agentId);
  if (!decision.allowed) {
    await audit(context, "component.refused", name, {
      bot: agentId,
      reason: decision.reason,
    });
    return context.json({ allowed: false, reason: decision.reason });
  }

  for (const functionName of functions) {
    if (await store.mayCall(name, functionName)) continue;
    const reason = functionRefusal(name, functionName);
    await audit(context, "component.function_refused", name, {
      bot: agentId,
      function: functionName,
      reason,
    });
    return context.json({ allowed: false, reason });
  }

  return context.json({ allowed: true });
}

export async function handlePostCall(
  context: ComponentRouteContext,
  name: string,
  deps: {
    store: ComponentStore;
    audit: ComponentAuditFn;
    canUseBot: BotAccessCheck;
  },
) {
  const { store, audit, canUseBot } = deps;
  const body = await readJsonBody(context);
  const functionName = typeof body?.function === "string" ? body.function : "";
  const agentId = typeof body?.agentId === "string" ? body.agentId : "";
  if (!functionName || !agentId) {
    return context.json(
      { error: "The function and the Bot are both required." },
      400,
    );
  }
  const rawArgs = body?.args;
  if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
    return context.json(
      { error: "Function arguments must be an object." },
      400,
    );
  }
  if (!(await canUseBot(context.var.actor, agentId))) {
    return context.json({ error: "There is no such Bot." }, 404);
  }

  const refuse = async (reason: string) => {
    await audit(context, "component.function_refused", name, {
      bot: agentId,
      function: functionName,
      reason,
    });
    return context.json({ allowed: false, reason });
  };

  const decision = await store.decide(name, agentId);
  if (!decision.allowed) return refuse(decision.reason);

  const fn = dataFunction(functionName);
  if (!fn) {
    return refuse(
      `There is no data function called ${functionName} in this deployment.`,
    );
  }
  if (!(await store.mayCall(name, functionName))) {
    return refuse(functionRefusal(name, functionName));
  }

  try {
    const data = await store.callFunction(functionName, rawArgs ?? {});
    await audit(context, "component.function_called", name, {
      bot: agentId,
      function: functionName,
      reads: fn.reads,
    });
    return context.json({ allowed: true, data });
  } catch (error) {
    await audit(context, "component.function_failed", name, {
      bot: agentId,
      function: functionName,
      failure: error instanceof Error ? error.message : "The read failed.",
    });
    return context.json(
      { allowed: true, error: "That data could not be read." },
      502,
    );
  }
}
