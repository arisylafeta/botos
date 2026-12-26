import { verifyConnectionAuth, verifySessionAuth } from "./callbacks/auth";
import { handleClaudeHook } from "./callbacks/hooks";
import {
  createSlidingRateLimiter,
  type SlidingRateLimiter,
} from "./callbacks/rate-limit";
import {
  type A2aJwtVerifier,
  type BgCallbackIngressDeps,
  CALLBACK_MAX_BODY_BYTES,
  type CallbackIngressContext,
  MAX_CLAUDE_STOP_HOOK_ACTIVE,
  type OwnerActiveCheck,
  type VerifiedConnectionAuth,
  type VerifiedSessionAuth,
} from "./callbacks/types";
import {
  handleConnectionWebhook,
  handleProactiveNotify,
  handleSessionWebhook,
} from "./callbacks/webhooks";

export {
  type A2aJwtVerifier,
  type BgCallbackIngressDeps,
  CALLBACK_MAX_BODY_BYTES,
  createSlidingRateLimiter,
  MAX_CLAUDE_STOP_HOOK_ACTIVE,
  type OwnerActiveCheck,
  type SlidingRateLimiter,
  type VerifiedConnectionAuth,
  type VerifiedSessionAuth,
};

export type BgCallbackIngress = ReturnType<typeof createBgCallbackIngress>;

export function createBgCallbackIngress(deps: BgCallbackIngressDeps) {
  const ctx: CallbackIngressContext = {
    runtime: deps.runtime,
    rateLimiter:
      deps.rateLimiter ??
      createSlidingRateLimiter(() => deps.runtime.now().getTime()),
    verifyA2aJwt: deps.verifyA2aJwt,
    isOwnerActive: deps.isOwnerActive,
  };

  return {
    verifySessionAuth: (input: Parameters<typeof verifySessionAuth>[1]) =>
      verifySessionAuth(ctx, input),
    verifyConnectionAuth: (input: Parameters<typeof verifyConnectionAuth>[1]) =>
      verifyConnectionAuth(ctx, input),
    handleClaudeHook: (input: Parameters<typeof handleClaudeHook>[1]) =>
      handleClaudeHook(ctx, input),
    handleSessionWebhook: (input: Parameters<typeof handleSessionWebhook>[1]) =>
      handleSessionWebhook(ctx, input),
    handleConnectionWebhook: (
      input: Parameters<typeof handleConnectionWebhook>[1],
    ) => handleConnectionWebhook(ctx, input),
    handleProactiveNotify: (
      input: Parameters<typeof handleProactiveNotify>[1],
    ) => handleProactiveNotify(ctx, input),
  };
}
