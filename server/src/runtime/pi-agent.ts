import {
  AgUiAbstractAgent,
  type AgUiAgentConfig,
  type AgUiBaseEvent,
  type AgUiEventStream,
  AgUiEventType,
  type AgUiMessage,
  type AgUiRunInput,
  type AgUiTool,
  createEventStream,
  type StreamSubscribeFn,
} from "@openbot/toolkit/turn";
import * as C from "./agui-compat";
import type { PiRuntimeTool } from "./pi-turn";

export * from "./pi-turn";

export type AgUiAgent = AgUiAbstractAgent;
export type { AgUiBaseEvent, AgUiMessage, AgUiRunInput };
export { AgUiAbstractAgent, AgUiEventType };
export type AgUiRunStream = AgUiEventStream<AgUiBaseEvent>;
export type PiAgUiAgentHooks = C.AgHooks<
  AgUiMessage,
  AgUiRunInput,
  AgUiRunStream
>;
export type PiAgUiAgentOptions = AgUiAgentConfig &
  Omit<C.AgRunOpts, "hooks"> & { hooks?: PiAgUiAgentHooks };

const asTool = (tool: AgUiTool) => ({
  name: tool.name,
  description: tool.description,
  parameters: tool.parameters,
});

/** Emits AG-UI events on a native zero-RxJS stream. */
export const createAgUiEventStream = (
  subscribeFn: StreamSubscribeFn<AgUiBaseEvent>,
): AgUiRunStream => createEventStream<AgUiBaseEvent>(subscribeFn);

export const createAgUiErrorStream = (message: string): AgUiRunStream =>
  createAgUiEventStream((obs) => {
    obs.next?.({ type: AgUiEventType.RUN_ERROR, message });
    obs.complete?.();
  });

export class PiAgUiAgent extends AgUiAbstractAgent {
  private readonly options: PiAgUiAgentOptions;
  private readonly host = C.newHost();
  constructor(options: PiAgUiAgentOptions = {}) {
    super(options);
    this.options = options;
  }
  override abortRun() {
    C.abortHost(this.host);
    super.abortRun();
  }
  steer(text: string) {
    return C.steerHost(this.host, text);
  }
  takeUnconsumedSteers() {
    return this.host.unconsumedSteers.splice(0);
  }
  setExtraSubagentTools(_tools: readonly PiRuntimeTool[]) {}
  getModelInfo() {
    return C.getModelInfo(this.options);
  }
  override clone(): PiAgUiAgent {
    return C.copyMw(this, new PiAgUiAgent(C.cloneOpts(this, this.options)));
  }
  override run(input: AgUiRunInput): AgUiRunStream {
    const raw = C.runStream(this.options, input, this.host, asTool);
    return this.options.hooks?.observe?.(raw) ?? raw;
  }
}
