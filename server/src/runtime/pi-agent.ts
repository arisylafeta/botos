import * as Ag from "@ag-ui/client";
import * as C from "./agui-compat";
import type { PiRuntimeTool } from "./pi-turn";

export * from "./pi-turn";

export type AgUiAgent = Ag.AbstractAgent;
export const AgUiAbstractAgent = Ag.AbstractAgent;
export const AgUiEventType = Ag.EventType;
export type AgUiBaseEvent = Ag.BaseEvent;
export type AgUiRunInput = Ag.RunAgentInput;
export type AgUiMessage = Ag.Message;
export type AgUiRunStream = ReturnType<Ag.AbstractAgent["run"]>;
type RunStream = AgUiRunStream;
export type PiAgUiAgentHooks = C.AgHooks<
  Ag.Message,
  Ag.RunAgentInput,
  RunStream
>;
export type PiAgUiAgentOptions = Ag.AgentConfig &
  Omit<C.AgRunOpts, "hooks"> & { hooks?: PiAgUiAgentHooks };

const SHELL = Ag.transformHttpEventStream(
  Ag.runHttpRequest(() => Promise.resolve(new Response(null))),
);
const asTool = (tool: Ag.Tool) => ({
  name: tool.name,
  description: tool.description,
  parameters: tool.parameters,
});

/** Emits AG-UI events on an RxJS-compatible stream without callers importing `rxjs` or `@ag-ui/client`. */
export const createAgUiEventStream = (
  subscribeFn: C.StreamSubscribeFn<Ag.BaseEvent>,
): RunStream => C.proxyStream<RunStream, Ag.BaseEvent>(SHELL, subscribeFn);

export const createAgUiErrorStream = (message: string): RunStream =>
  createAgUiEventStream((obs) => {
    obs.next?.({ type: Ag.EventType.RUN_ERROR, message });
    obs.complete?.();
  });

export class PiAgUiAgent extends Ag.AbstractAgent {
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
  override run(input: Ag.RunAgentInput): RunStream {
    const raw = C.runStream<RunStream, Ag.BaseEvent>(
      SHELL,
      this.options,
      input,
      this.host,
      asTool,
    );
    return this.options.hooks?.observe?.(raw) ?? raw;
  }
}
