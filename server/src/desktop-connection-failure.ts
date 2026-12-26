import { timingSafeEqual } from "node:crypto";
import type { Env, Hono } from "hono";
import {
  isModelUnavailableMessage,
  reportModelRejected,
} from "./model-rejection";

export type DesktopConnectionFailure =
  | { connection: "model"; code: "provider_authentication_failed" }
  | { connection: "intelligence"; code: "intelligence_authentication_failed" }
  | { connection: "organization"; code: "organization_authentication_failed" };

const failures = new Map<
  DesktopConnectionFailure["connection"],
  DesktopConnectionFailure
>();

/** Session-only signal for the native host. Never retains provider messages or credentials. */
export function recordDesktopConnectionFailure(
  failure: DesktopConnectionFailure,
): void {
  failures.set(failure.connection, failure);
}

export function clearDesktopConnectionFailure(
  connection: DesktopConnectionFailure["connection"],
): void {
  failures.delete(connection);
}

export function mountDesktopConnectionFailure<T extends Env>(
  app: Hono<T>,
  hostToken: string | undefined,
): void {
  const expected = hostToken?.trim();
  if (!expected) return;
  app.get("/api/desktop/connection-failure", (context) => {
    const offered = context.req.header("x-openbot-desktop-host-token") ?? "";
    const a = Buffer.from(offered);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      return context.json({ error: "unauthorised" }, 401);
    context.header("Cache-Control", "no-store");
    return context.json(failures.values().next().value ?? null);
  });
}

/** Only provider SDK errors qualify; a harness HTTP 401 is a different credential.
 * A provider 403 can mean missing project/resource permission, not expired credentials.
 */
export function isModelAuthenticationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "OpenBotModelAuthenticationError") return true;
  if (
    error.name === "AI_APICallError" &&
    "statusCode" in error &&
    error.statusCode === 401
  )
    return true;
  return (
    error.cause !== error &&
    error.cause instanceof Error &&
    isModelAuthenticationError(error.cause)
  );
}

type ModelEventLike = { type: string; code?: unknown; message?: unknown };
type ObserverLike<T> = {
  closed?: boolean;
  next?: (value: T) => void;
  error?: (err: unknown) => void;
  complete?: () => void;
  add?: (teardown: unknown) => void;
};
type SubscribableStream = {
  subscribe: (...args: never[]) => unknown;
};

function handleModelEvent(event: ModelEventLike): void {
  if (
    event.type === "RUN_ERROR" &&
    event.code === "OPENBOT_MODEL_AUTH_REQUIRED"
  ) {
    recordDesktopConnectionFailure({
      connection: "model",
      code: "provider_authentication_failed",
    });
  } else if (
    event.type === "RUN_ERROR" &&
    isModelUnavailableMessage(String(event.message ?? ""))
  ) {
    reportModelRejected();
  } else if (
    event.type === "TEXT_MESSAGE_CONTENT" ||
    event.type === "TOOL_CALL_START"
  ) {
    clearDesktopConnectionFailure("model");
  }
}

function handleModelError(error: unknown): void {
  if (isModelAuthenticationError(error)) {
    recordDesktopConnectionFailure({
      connection: "model",
      code: "provider_authentication_failed",
    });
  } else if (
    error instanceof Error &&
    isModelUnavailableMessage(
      `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`,
    )
  ) {
    reportModelRejected();
  }
}

export function observeModelConnection<
  TEvent extends ModelEventLike,
  TStream extends SubscribableStream,
>(stream: TStream): TStream {
  return new Proxy(stream, {
    get(target, prop, receiver) {
      if (prop !== "subscribe") {
        return Reflect.get(target, prop, receiver);
      }
      return (
        observerOrNext?: ObserverLike<TEvent> | ((value: TEvent) => void),
        errorFn?: (err: unknown) => void,
        completeFn?: () => void,
      ) => {
        const isObj =
          Boolean(observerOrNext) && typeof observerOrNext === "object";
        const obsObj = isObj
          ? (observerOrNext as ObserverLike<TEvent>)
          : undefined;
        const obs: ObserverLike<TEvent> =
          typeof observerOrNext === "function"
            ? { next: observerOrNext, error: errorFn, complete: completeFn }
            : (obsObj ?? {});
        let inner: { unsubscribe?: () => void } | undefined;
        const sub = Reflect.apply(
          target.subscribe as (o: ObserverLike<TEvent>) => unknown,
          target,
          [
            {
              next: (event: TEvent) => {
                handleModelEvent(event);
                obs.next?.(event);
                if (obsObj?.closed) inner?.unsubscribe?.();
              },
              error: (error: unknown) => {
                handleModelError(error);
                obs.error?.(error);
              },
              complete: () => {
                obs.complete?.();
              },
            },
          ],
        );
        if (sub && typeof sub === "object") {
          inner = sub as { unsubscribe?: () => void };
          obsObj?.add?.(sub);
          if (obsObj?.closed) inner.unsubscribe?.();
        }
        return sub;
      };
    },
  });
}
