import type { ConnectorTransport } from "../../../server/src/plugins/connector-types";
import { brandFingerprintedTools } from "../../../server/src/plugins/mcp-integrity";
import * as transport from "./transport";

export { createArcadeClient, normalizeArcadeError } from "./adapter";
export * from "./transport";

export function createArcadeConnectorTransport(): ConnectorTransport {
  return {
    kind: "arcade",
    async listTools(conn, signal) {
      signal.throwIfAborted();
      const tools = await transport.listTools(conn);
      signal.throwIfAborted();
      return brandFingerprintedTools(tools, { trustedFirstParty: false });
    },
    async callTool(conn, call, signal) {
      signal.throwIfAborted();
      const result = await transport.callTool(conn, call.name, call.args);
      signal.throwIfAborted();
      return result;
    },
  };
}
