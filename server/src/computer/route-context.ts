import type { Context } from "hono";
import { ApprovalNeedsConversationError } from "../approvals/types";
import type { AppVariables } from "../auth/guards";
import type { ComputerSeat } from "./computer-key";
import {
  type ActionActor,
  ActionRefusedError,
  ActionUnfinishedError,
  type ComputerGateway,
  ComputerStillStartingError,
  ComputerUnavailableError,
  ElementNotFoundError,
  HandoffRequestError,
  HumanHasControlError,
  StaleSnapshotError,
  WorkspaceNotFoundError,
  WorkspaceRefusedError,
  WorkspaceRequestError,
  WorkspaceTooLargeError,
} from "./gateway";
import type { ComputerProvider } from "./provider-types";

export type ComputerContext = Context<{ Variables: AppVariables }>;
export type BadRequest = { error: string };

export const badRef: BadRequest = {
  error:
    "A ref and the snapshotId it came from are both required. Take a snapshot first.",
};

export const badDeltaY: BadRequest = {
  error: "deltaY must be a finite number of pixels.",
};

export function usableDeltaY(value: unknown): boolean {
  return value === undefined || Number.isFinite(value);
}

export function seatOf(
  gateway: Pick<ComputerGateway, "seatFor">,
  context: ComputerContext,
): Promise<ComputerSeat> {
  return gateway.seatFor(
    context.req.param("botId") ?? "default",
    context.var.actor.id,
  );
}

/** Shared acting-route runner: resolves seat + actor, runs handler, and maps failures to HTTP status. */
export async function act(
  context: ComputerContext,
  seatFor: (botId: string, personId: string) => Promise<ComputerSeat>,
  handler: (
    seat: ComputerSeat,
    actor: ActionActor,
    body: Record<string, unknown> | null,
    signal: AbortSignal,
  ) => Promise<unknown> | BadRequest,
) {
  const botId = context.req.param("botId") ?? "default";
  const record = context.var.actor;
  const body = (await context.req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  try {
    const result = await handler(
      await seatFor(botId, record.id),
      actorOf(record),
      body,
      context.req.raw.signal,
    );
    if (isBadRequest(result)) return context.json(result, 400);
    return context.json(result as Record<string, unknown>);
  } catch (error) {
    return actionFailure(context, error);
  }
}

const DEV_ACTOR_EMAIL = "dev@openbot.local";

/** Derives audit actor identity (omitting FK `userId` for the synthetic local dev actor). */
export function actorOf(record: AppVariables["actor"]): ActionActor {
  return {
    id: record.id,
    ...(record.email === DEV_ACTOR_EMAIL ? {} : { userId: record.id }),
  };
}

export function actionFailure(context: ComputerContext, error: unknown) {
  if (error instanceof ActionRefusedError) {
    return context.json({ error: error.message, rule: error.rule }, 403);
  }
  return context.json(errorBody(error), statusFor(error));
}

export function isBadRequest(value: unknown): value is BadRequest {
  return (
    !!value &&
    typeof value === "object" &&
    "error" in value &&
    !("action" in value)
  );
}

export function asRef(
  body: Record<string, unknown> | null,
): { ref: string; snapshotId: number } | undefined {
  if (typeof body?.ref !== "string" || !body.ref) return undefined;
  if (
    typeof body?.snapshotId !== "number" ||
    !Number.isInteger(body.snapshotId)
  ) {
    return undefined;
  }
  return { ref: body.ref, snapshotId: body.snapshotId };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function errorBody(error: unknown): Record<string, unknown> {
  return {
    error: describe(error),
    ...(error instanceof HumanHasControlError
      ? {
          humanHasControl: true,
          requestId: error.requestId,
          handoff: error.handoff,
        }
      : {}),
    ...(error instanceof StaleSnapshotError
      ? {
          stale: true,
          ...(error.snapshotRequired ? { snapshotRequired: true } : {}),
        }
      : {}),
    ...(error instanceof HandoffRequestError
      ? { controlRequestError: true }
      : {}),
    ...(error instanceof ActionUnfinishedError
      ? { unfinished: error.unfinished }
      : {}),
    ...(error instanceof ComputerStillStartingError
      ? { starting: true, notPerformed: true }
      : {}),
    ...(error instanceof ApprovalNeedsConversationError
      ? { needsConversation: true, notPerformed: true }
      : {}),
  };
}

export function handoffId(body: Record<string, unknown> | null): string {
  if (
    typeof body?.requestId !== "string" ||
    !body.requestId.trim() ||
    body.requestId.length > 200
  )
    throw new HandoffRequestError("A requestId is required.", 400);
  return body.requestId;
}

export function statusFor(
  error: unknown,
): 400 | 403 | 404 | 409 | 413 | 500 | 503 {
  if (error instanceof HandoffRequestError) return error.status;
  if (error instanceof StaleSnapshotError) return 409;
  if (error instanceof HumanHasControlError) return 409;
  if (error instanceof ElementNotFoundError) return 409;
  if (error instanceof ActionUnfinishedError) return 409;
  if (error instanceof ApprovalNeedsConversationError) return 409;
  if (
    error instanceof ComputerUnavailableError &&
    /control/i.test(error.message)
  ) {
    return 409;
  }
  if (error instanceof WorkspaceRefusedError) return 403;
  if (error instanceof WorkspaceRequestError) return 400;
  if (error instanceof WorkspaceNotFoundError) return 404;
  if (error instanceof WorkspaceTooLargeError) return 413;
  if (error instanceof ComputerUnavailableError) return 503;
  return 500;
}

export function samePage(a: string, b: string): boolean {
  const tidy = (value: string) => {
    try {
      const parsed = new URL(value);
      parsed.hash = "";
      return parsed.toString().replace(/\/$/, "");
    } catch {
      return value.replace(/\/$/, "");
    }
  };
  return tidy(a) === tidy(b);
}

export function frameIsOfThisPage(
  shotUrl: string | undefined,
  pageUrl: string,
  isolation: ComputerProvider["isolation"],
): { ok: true } | { ok: false; why: string } {
  if (shotUrl === undefined) {
    if (isolation === "per-person") return { ok: true };
    return {
      ok: false,
      why: "this computer is shared and the screenshot did not say which page it is of, so it cannot be told apart from another Bot's",
    };
  }
  if (!samePage(shotUrl, pageUrl)) {
    return { ok: false, why: `the screen showed ${shotUrl}` };
  }
  return { ok: true };
}
