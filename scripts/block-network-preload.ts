/**
 * Offline Tier-1 test preload for SupaBots.
 *
 * Usage:
 *   env -i PATH="$PATH" HOME="$HOME" bun test --preload ./scripts/block-network-preload.ts ...
 *
 * Closes all non-loopback egress (fetch, Bun.fetch, node:http(s), node:net/tls, Bun.connect,
 * http2, WebSocket, dgram, Bun.udpSocket) via the canonical network guard so Tier-1 unit and
 * characterization suites run deterministically with zero env vars and zero network access.
 */

import "../tests/support/network-guard";

export const OFFLINE_PRELOAD_MARKER = Symbol.for(
  "supabots:block-network-preload",
);

(globalThis as Record<PropertyKey, unknown>)[OFFLINE_PRELOAD_MARKER] = true;
