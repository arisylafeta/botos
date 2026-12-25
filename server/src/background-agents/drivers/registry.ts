import { BgAgentValidationError } from "../errors";
import { createA2aDriver } from "./a2a-driver";
import {
  createAcpRemoteDriver,
  createAcpStdioDriver,
  createDesktopAcpDriver,
} from "./acp-driver";
import { createClaudeNativeDriver } from "./claude-native-driver";
import { createCliJsonlDriver } from "./cli-jsonl-driver";
import { createCodexAppServerDriver } from "./codex-app-server-driver";
import { createHermesGatewayDriver } from "./hermes-driver";
import { createHttpAsyncDriver } from "./http-async-driver";
import { createOpenClawGatewayDriver } from "./openclaw-driver";
import { createPiRpcDriver } from "./pi-rpc-driver";
import type { BackgroundAgentDriver, BackgroundAgentDriverId } from "./types";

export interface DriverRegistry {
  register(driver: BackgroundAgentDriver): void;
  unregister(id: BackgroundAgentDriverId): boolean;
  get(id: BackgroundAgentDriverId): BackgroundAgentDriver | undefined;
  require(id: BackgroundAgentDriverId): BackgroundAgentDriver;
  has(id: BackgroundAgentDriverId): boolean;
  list(): BackgroundAgentDriverId[];
  disposeConnection(connectionId: string): Promise<void>;
}

/**
 * In-memory registry mapping each canonical `BackgroundAgentDriverId` to its
 * concrete protocol adapter (`AcpDriver`, `HermesGatewayDriver`, `CodexAppServerDriver`,
 * `FakeBackgroundAgentDriver`, etc.).
 */
export function createDriverRegistry(
  initialDrivers: readonly BackgroundAgentDriver[] = [],
): DriverRegistry {
  const drivers = new Map<BackgroundAgentDriverId, BackgroundAgentDriver>();
  for (const driver of initialDrivers) {
    drivers.set(driver.id, driver);
  }

  return {
    register(driver) {
      drivers.set(driver.id, driver);
    },

    unregister(id) {
      return drivers.delete(id);
    },

    get(id) {
      return drivers.get(id);
    },

    require(id) {
      const driver = drivers.get(id);
      if (!driver) {
        throw new BgAgentValidationError(
          `No driver is registered for background agent driver "${id}".`,
        );
      }
      return driver;
    },

    has(id) {
      return drivers.has(id);
    },

    list() {
      return [...drivers.keys()];
    },

    async disposeConnection(connectionId) {
      await Promise.allSettled(
        [...drivers.values()].map((driver) =>
          driver.disposeConnection
            ? driver.disposeConnection(connectionId)
            : Promise.resolve(),
        ),
      );
    },
  };
}

/**
 * Creates the production driver registry pre-populated with all 11 real
 * Background Agent protocol drivers (`acp_stdio`, `desktop_acp`, `acp_remote`,
 * `a2a_http`, `hermes_gateway`, `openclaw_gateway`, `http_async`, `cli_jsonl`,
 * `codex_app_server`, `claude_native`, `pi_rpc`).
 */
export function createDefaultDriverRegistry(): DriverRegistry {
  return createDriverRegistry([
    createAcpStdioDriver(),
    createDesktopAcpDriver(),
    createAcpRemoteDriver(),
    createA2aDriver(),
    createHermesGatewayDriver(),
    createOpenClawGatewayDriver(),
    createHttpAsyncDriver(),
    createCliJsonlDriver(),
    createCodexAppServerDriver(),
    createClaudeNativeDriver(),
    createPiRpcDriver(),
  ]);
}
