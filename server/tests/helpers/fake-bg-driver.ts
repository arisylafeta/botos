import { randomUUID } from "node:crypto";
import type {
  BackgroundAgentDriver,
  BackgroundAgentDriverId,
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "../../src/background-agents/drivers/types";

export type FakeDriverRecordedStart = {
  ctx: DriverConnectionContext;
  input: DriverStartInput;
  handle: DriverRunHandle;
};

export type FakeDriverRecordedSteer = {
  ctx: DriverConnectionContext;
  ref: { externalSessionId: string; externalRunId: string };
  instruction: string;
  mode?: "auto" | "steer" | "follow_up";
};

export type FakeDriverRecordedPermission = {
  ctx: DriverConnectionContext;
  ref: { externalSessionId: string; externalRunId: string };
  requestId: string;
  reply: PermissionReply;
};

export type FakeDriverRecordedInput = {
  ctx: DriverConnectionContext;
  ref: { externalSessionId: string; externalRunId: string };
  requestId: string;
  answer: string;
};

export type FakeDriverRecordedCancel = {
  ctx: DriverConnectionContext;
  ref: { externalSessionId: string; externalRunId: string };
};

export type FakeDriverRecordedReattach = {
  ctx: DriverConnectionContext;
  ref: {
    sessionId: string;
    runId: string;
    externalSessionId: string;
    externalRunId: string;
    cursor?: string;
  };
};

export const DEFAULT_FAKE_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: true,
  httpPushHooks: false,
  pushWebhooks: true,
  costTelemetry: "exact",
  resumableWatchCursor: true,
};

export type FakeBackgroundAgentDriverOptions = {
  id?: BackgroundAgentDriverId;
  capabilities?: Partial<DriverCapabilities>;
  attachRequired?: boolean;
  onProbe?: (ctx: DriverConnectionContext) => Promise<DriverProbeResult>;
  onStart?: (
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
    defaultHandle: DriverRunHandle,
  ) => Promise<DriverRunHandle | undefined> | DriverRunHandle | undefined;
  onReattach?: (
    ctx: DriverConnectionContext,
    ref: FakeDriverRecordedReattach["ref"],
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ) => Promise<void>;
  onSteer?: (entry: FakeDriverRecordedSteer) => Promise<void> | void;
  onResolvePermission?: (
    entry: FakeDriverRecordedPermission,
  ) => Promise<void> | void;
  onRespondInput?: (entry: FakeDriverRecordedInput) => Promise<void> | void;
  onCancel?: (entry: FakeDriverRecordedCancel) => Promise<void> | void;
  onIngestWebhook?: (
    rawBody: string,
    headers: Record<string, string>,
  ) => Promise<BgAgentEvent[]> | BgAgentEvent[];
};

/**
 * Deterministic in-memory `BackgroundAgentDriver` for unit, integration, concurrency,
 * failover, and security tests. Records every call and lets tests drive events directly.
 */
export class FakeBackgroundAgentDriver implements BackgroundAgentDriver {
  readonly id: BackgroundAgentDriverId;
  readonly capabilities: DriverCapabilities;
  readonly probes: DriverConnectionContext[] = [];
  readonly starts: FakeDriverRecordedStart[] = [];
  readonly steers: FakeDriverRecordedSteer[] = [];
  readonly permissions: FakeDriverRecordedPermission[] = [];
  readonly inputs: FakeDriverRecordedInput[] = [];
  readonly cancels: FakeDriverRecordedCancel[] = [];
  readonly reattaches: FakeDriverRecordedReattach[] = [];
  readonly disposedConnections: string[] = [];

  private readonly eventListeners = new Map<
    string,
    (e: BgAgentEvent) => void
  >();
  private readonly options: FakeBackgroundAgentDriverOptions;

  constructor(options: FakeBackgroundAgentDriverOptions = {}) {
    this.id = options.id ?? "acp_stdio";
    this.capabilities = {
      ...DEFAULT_FAKE_CAPABILITIES,
      ...(options.capabilities ?? {}),
    };
    this.options = options;
  }

  /** Push a synthetic `BgAgentEvent` to an active started/reattached run. */
  emit(runId: string, event: BgAgentEvent): boolean {
    const listener = this.eventListeners.get(runId);
    if (!listener) return false;
    listener(event);
    return true;
  }

  reset(): void {
    this.probes.length = 0;
    this.starts.length = 0;
    this.steers.length = 0;
    this.permissions.length = 0;
    this.inputs.length = 0;
    this.cancels.length = 0;
    this.reattaches.length = 0;
    this.disposedConnections.length = 0;
    this.eventListeners.clear();
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    this.probes.push(ctx);
    if (this.options.onProbe) {
      return this.options.onProbe(ctx);
    }
    return {
      ok: true,
      status: "online",
      version: "fake-1.0.0",
      capabilities: this.capabilities,
    };
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    this.eventListeners.set(input.runId, onEvent);
    const defaultHandle: DriverRunHandle = {
      externalSessionId:
        input.externalSessionId ?? `ext_sess_${randomUUID().slice(0, 8)}`,
      externalRunId: `ext_run_${randomUUID().slice(0, 8)}`,
      attachRequired: this.options.attachRequired ?? false,
    };
    const customHandle = this.options.onStart
      ? await this.options.onStart(ctx, input, onEvent, defaultHandle)
      : undefined;
    const handle = customHandle ?? defaultHandle;
    this.starts.push({ ctx, input, handle });
    return handle;
  }

  async reattachWatch(
    ctx: DriverConnectionContext,
    ref: FakeDriverRecordedReattach["ref"],
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    this.eventListeners.set(ref.runId, onEvent);
    this.reattaches.push({ ctx, ref });
    if (this.options.onReattach) {
      await this.options.onReattach(ctx, ref, onEvent, signal);
    }
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode?: "auto" | "steer" | "follow_up",
  ): Promise<void> {
    const entry: FakeDriverRecordedSteer = { ctx, ref, instruction, mode };
    this.steers.push(entry);
    await this.options.onSteer?.(entry);
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const entry: FakeDriverRecordedPermission = { ctx, ref, requestId, reply };
    this.permissions.push(entry);
    await this.options.onResolvePermission?.(entry);
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    const entry: FakeDriverRecordedInput = { ctx, ref, requestId, answer };
    this.inputs.push(entry);
    await this.options.onRespondInput?.(entry);
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const entry: FakeDriverRecordedCancel = { ctx, ref };
    this.cancels.push(entry);
    await this.options.onCancel?.(entry);
  }

  async ingestWebhook(
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<BgAgentEvent[]> {
    if (this.options.onIngestWebhook) {
      return this.options.onIngestWebhook(rawBody, headers);
    }
    return [];
  }

  async disposeConnection(connectionId: string): Promise<void> {
    this.disposedConnections.push(connectionId);
  }
}
