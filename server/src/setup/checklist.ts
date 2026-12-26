import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { DeploymentConfig } from "../config";
import type { CredentialStatusReader } from "../credentials";
import type { Edition } from "../edition";
import type { ModelCheckOutcome } from "../model-availability-check";
import type { BrokerProvider } from "../plugins/access";
import type { PiProviderId } from "../runtime/provider-auth";
import {
  type IntelligenceFact,
  intelligenceFact,
  KEY_NAME,
  type ModelVerdict,
  type RuntimeEntitlementResponse,
  type SetupChecklist,
  type SetupFacts,
  type SetupStatus,
  setupRows,
} from "./checklist-rows";

export {
  entitlementAdvice,
  type IntelligenceFact,
  intelligenceFact,
  type ModelVerdict,
  type RuntimeEntitlementResponse,
  type SetupChecklist,
  type SetupFacts,
  type SetupFix,
  type SetupRow,
  type SetupRowId,
  type SetupStatus,
  setupRows,
} from "./checklist-rows";

/** Minimum spacing between repeated "Check again" presses for the same key. */
export const RECHECK_INTERVAL_MS = 10_000;

/** How long a working answer from another service is served before a read asks again. */
export const ANSWER_KEPT_MS = 5 * 60_000;

const INTELLIGENCE_TIMEOUT_MS = 5_000;

const READY_ENTITLEMENT: RuntimeEntitlementResponse = {
  status: "ready",
  entitlement: { active: true },
};

/** The provider's answer about the key in use now. */
export function modelVerdict(
  check: { outcome: ModelCheckOutcome; stamp: string | null } | undefined,
  stamp: string | null,
): ModelVerdict {
  if (!check || stamp === null || check.stamp !== stamp) return "not_checked";
  const { outcome } = check;
  if (outcome.kind === "available") return "available";
  if (outcome.kind === "skipped") return "cannot_check";
  if (outcome.line.type === "model-credential-rejected") return "refused_key";
  if (outcome.line.type === "model-unavailable") return "refused_model";
  return "not_checked";
}

/** Where the key the built-in Bots answer with comes from, plus a stamp naming that key. */
export async function modelKeyOf(input: {
  plan: boolean;
  provider: PiProviderId;
  keyId: string;
  credentials: CredentialStatusReader;
  environment: Record<string, string | undefined>;
}): Promise<{
  source: SetupFacts["model"]["source"];
  stamp: string | null;
}> {
  if (input.plan) return { source: "plan", stamp: "plan" };
  const stored = (await input.credentials.list()).find(
    (credential) =>
      credential.kind === "model" &&
      credential.provider === input.provider &&
      credential.keyId === input.keyId &&
      credential.revokedAt === null,
  );
  if (stored) return { source: "credential", stamp: `credential:${stored.id}` };
  return input.environment[KEY_NAME[input.provider]]?.trim()
    ? { source: "environment", stamp: "environment" }
    : { source: null, stamp: null };
}

/** What the route needs: the product's name, the facts, and a way to ask again. */
export type SetupSources = {
  productName: string;
  edition?: Edition;
  localEvaluation: boolean;
  facts: () => Promise<SetupFacts>;
  recheck: () => Promise<void>;
};

function withinTime<T>(promise: Promise<T>, ms: number): Promise<T | Error> {
  return Promise.race([
    promise.catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    ),
    new Promise<Error>((resolve) => {
      const timer = setTimeout(
        () => resolve(new Error("No answer in time.")),
        ms,
      );
      timer.unref?.();
    }),
  ]);
}

function unanswered(
  intelligence: IntelligenceFact,
  model: Pick<SetupFacts["model"], "source" | "verdict">,
): boolean {
  const keyInHand =
    model.source === "credential" || model.source === "environment";
  return (
    intelligence.state === "unreachable" ||
    (keyInHand && model.verdict === "not_checked")
  );
}

/** The facts read from this server's configuration and stores. */
export function createSetupSources(input: {
  productName: string;
  config: Pick<DeploymentConfig, "singleUser" | "edition">;
  environment: Record<string, string | undefined>;
  model: {
    provider: PiProviderId;
    keyId: string;
    defaultModel: string;
    plan: boolean;
    check?: () => Promise<ModelCheckOutcome>;
  };
  credentials: CredentialStatusReader;
  modelCheckAtBoot?: Promise<
    { outcome: ModelCheckOutcome; stamp: string | null } | undefined
  >;
  entitlements?: () => Promise<RuntimeEntitlementResponse>;
  computer: boolean;
  computerCheck?: () => Promise<SetupStatus>;
  apps: { configured: boolean; provider: BrokerProvider };
  chat: boolean;
}): SetupSources {
  const keyFacts = {
    plan: input.model.plan,
    provider: input.model.provider,
    keyId: input.model.keyId,
    credentials: input.credentials,
    environment: input.environment,
  };
  const askIntelligence = () =>
    input.entitlements
      ? withinTime(input.entitlements(), INTELLIGENCE_TIMEOUT_MS).then(
          (answer) => intelligenceFact(answer, input.config.edition),
        )
      : Promise.resolve(
          intelligenceFact(READY_ENTITLEMENT, input.config.edition),
        );

  const askComputer = async (): Promise<SetupStatus> => {
    if (!input.computer) return "needs_setup";
    if (!input.computerCheck) return "not_checked";
    try {
      return await input.computerCheck();
    } catch {
      return "needs_setup";
    }
  };

  type Round = {
    at: number;
    intelligence: Promise<IntelligenceFact>;
    modelCheck: Promise<
      { outcome: ModelCheckOutcome; stamp: string | null } | undefined
    >;
    computerStatus: Promise<SetupStatus>;
  };

  let kept: Round = {
    at: Date.now(),
    intelligence: askIntelligence(),
    modelCheck: (input.modelCheckAtBoot ?? Promise.resolve(undefined)).catch(
      () => undefined,
    ),
    computerStatus: askComputer(),
  };

  let lastRecheck: {
    at: number;
    stamp: string | null;
    done: Promise<void>;
    answered: boolean | null;
  } | null = null;

  const ask = async (by: "read" | "press") => {
    const now = Date.now();
    const key = await modelKeyOf(keyFacts);
    const last = lastRecheck;
    if (
      last &&
      now - last.at < RECHECK_INTERVAL_MS &&
      last.stamp === key.stamp &&
      (by === "read" || last.answered !== false)
    )
      return last.done;
    const check = input.model.check;
    const round: Round = {
      at: now,
      intelligence: askIntelligence(),
      computerStatus: askComputer(),
      modelCheck: check
        ? (async () =>
            key.stamp === null
              ? undefined
              : { outcome: await check(), stamp: key.stamp })().catch(
            () => undefined,
          )
        : kept.modelCheck,
    };
    const asked: NonNullable<typeof lastRecheck> = {
      at: now,
      stamp: key.stamp,
      answered: null,
      done: Promise.all([
        round.intelligence,
        round.modelCheck,
        round.computerStatus,
      ]).then(([intelligence, modelCheck]) => {
        if (round.at >= kept.at) kept = round;
        asked.answered = !unanswered(intelligence, {
          source: key.source,
          verdict: modelVerdict(modelCheck, key.stamp),
        });
      }),
    };
    asked.done.catch(() => {
      asked.answered = false;
    });
    lastRecheck = asked;
    return asked.done;
  };

  return {
    productName: input.productName,
    edition: input.config.edition,
    localEvaluation: input.config.singleUser,
    facts: async () => {
      const round = kept;
      const [key, check, intelligence, computerStatus] = await Promise.all([
        modelKeyOf(keyFacts),
        round.modelCheck,
        round.intelligence,
        round.computerStatus,
      ]);
      const facts: SetupFacts = {
        intelligence,
        model: {
          provider: input.model.provider,
          source: key.source,
          verdict: modelVerdict(check, key.stamp),
          model: input.model.defaultModel,
        },
        computer: input.computer,
        computerStatus,
        apps: input.apps,
        chat: input.chat,
      };
      if (
        Date.now() - round.at >= ANSWER_KEPT_MS ||
        unanswered(facts.intelligence, facts.model)
      ) {
        ask("read").catch(() => {});
      }
      return facts;
    },
    recheck: () => ask("press"),
  };
}

/** `GET /` answers the checklist; `POST /check` refreshes and answers the same way. */
export function createSetupRoutes(
  sources: SetupSources,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    console.error(
      JSON.stringify({
        type: "setup-checklist-route-error",
        error: error.name,
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json(
      { error: "Couldn't check your setup. Try again." },
      503,
    );
  });
  const answer = async (context: {
    var: AppVariables;
    json: (body: { checklist: SetupChecklist }) => Response;
  }) => {
    const audience =
      context.var.actor.role === "admin" || sources.localEvaluation
        ? "admin"
        : "member";
    const facts = await sources.facts();
    return context.json({
      checklist: {
        audience,
        rows: setupRows(facts, {
          productName: sources.productName,
          audience,
          ...(sources.edition ? { edition: sources.edition } : {}),
        }),
      },
    });
  };
  routes.get("/", answer);
  routes.post("/check", async (context) => {
    await sources.recheck();
    return answer(context);
  });
  return routes;
}
