import type {
  ConnectorToolCall,
  ConnectorToolResult,
  ConnectorTransport,
  CuratedTransportKind,
  ResolvedConnection,
  TransportKind,
  VendorTransport,
} from "./connector-types";
import * as driveRest from "./google-drive-rest";
import * as mcp from "./mcp";
import { brandFingerprintedTools } from "./mcp-integrity";

export type {
  ConnectorToolCall,
  ConnectorToolResult,
  ConnectorTransport,
  CuratedTransportKind,
  ResolvedConnection,
  TransportKind,
  VendorTransport,
};

/**
 * Dynamic transport registry. Core registers only cycle-free native transports (`mcp`,
 * `google-drive-rest`); builtin-routines and opt-in broker extensions self-register via
 * {@link registerTransport} so this module never imports them.
 */
const registry = new Map<TransportKind, VendorTransport>([
  ["mcp", mcp],
  ["google-drive-rest", driveRest],
]);

export function registerTransport(
  kind: TransportKind,
  impl: VendorTransport,
): void {
  registry.set(kind, impl);
}

export function unregisterTransport(kind: TransportKind): void {
  registry.delete(kind);
}

export function hasTransport(kind: TransportKind): boolean {
  return registry.has(kind);
}

export function transportFor(kind: TransportKind): VendorTransport {
  const found = registry.get(kind);
  if (!found) {
    throw new Error(
      `Transport "${kind}" is not registered. Load and register its adapter before invoking transportFor("${kind}").`,
    );
  }
  return found;
}

/** Wraps a registered {@link VendorTransport} into the fingerprinted {@link ConnectorTransport} SPI. */
export function toConnectorTransport(
  kind: TransportKind,
  impl?: VendorTransport,
): ConnectorTransport {
  const target = impl ?? transportFor(kind);
  return {
    kind,
    async listTools(conn, signal) {
      signal.throwIfAborted();
      const tools = await target.listTools(conn);
      signal.throwIfAborted();
      return brandFingerprintedTools(tools, {
        trustedFirstParty: conn.trustedFirstParty === true,
      });
    },
    async callTool(conn, call, signal) {
      signal.throwIfAborted();
      const result = await target.callTool(conn, call.name, call.args);
      signal.throwIfAborted();
      return result;
    },
  };
}
