import * as Ag from "@ag-ui/client";
import * as C from "./agui-compat";
import type { PiRuntimeTool } from "./pi-turn";

export * from "./pi-turn";

type RunStream = ReturnType<Ag.AbstractAgent["run"]>;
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
