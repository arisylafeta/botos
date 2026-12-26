import type { BgCallbackIngress } from "./callbacks";
import type { DriverRegistry } from "./drivers/registry";
import type { McpCallbackServer } from "./mcp-callback";
import type { BackgroundAgentRunners } from "./runners";
import type { BackgroundAgentRuntime } from "./runtime";
import type { BgAgentRegistryStore } from "./store";

/**
 * Narrow facade describing a wired Background Agents subsystem at the composition root.
 */
export interface BackgroundAgentModule {
  readonly store: BgAgentRegistryStore;
  readonly runtime: BackgroundAgentRuntime;
  readonly runners: BackgroundAgentRunners;
  readonly callbacks: BgCallbackIngress;
  readonly mcp: McpCallbackServer;
  readonly driverRegistry: DriverRegistry;
  dispose(timeoutMs?: number): Promise<void>;
}

export * from "./actor-types";
export * from "./callbacks";
export * from "./drivers/detect-local";
export * from "./drivers/registry";
export type {
  AuthMode as DriverAuthMode,
  BackgroundAgentDriver,
  BackgroundAgentDriverId as DriverContractId,
  BgAgentEvent,
  DriverCapabilities as DriverContractCapabilities,
  DriverCommandConfig,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRemoteConfig,
  DriverRunHandle,
  DriverStartInput,
  ExecutionLocality as DriverExecutionLocality,
  PermissionReply,
  RunStatus as DriverRunStatus,
} from "./drivers/types";
export * from "./errors";
export * from "./events";
export * from "./mcp-callback";
export * from "./permission-policy";
export * from "./routes";
export * from "./runners";
export * from "./runtime";
export * from "./store";
export * from "./tools";
export * from "./worktree-manager";
