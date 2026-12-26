import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import type { Capability } from "./capability-types";
import type { Snapshot } from "./controls-eval";
import type { EnterpriseStore } from "./settings-store";

export type ControlsRuntime = {
  store: EnterpriseStore;
  deps: {
    database: Database;
    auditStore: AuditStore;
    builtInModel?: string;
    pickedModel?: (
      actorId: string,
      threadId: string,
    ) => Promise<string | undefined>;
  };
  snapshot: () => Snapshot | undefined;
  capabilityFor: (userId: string, capability: Capability) => Promise<boolean>;
};

let runtime: ControlsRuntime | undefined;

export function getControlsRuntime(): ControlsRuntime | undefined {
  return runtime;
}

export function setControlsRuntime(next: ControlsRuntime | undefined): void {
  runtime = next;
}
