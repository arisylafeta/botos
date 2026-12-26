import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "./actor-types";
import { createCredentialActions } from "./store/credentials";
import { createGrantActions } from "./store/grants";
import { createMutationActions } from "./store/mutations";
import { createQueryAndDeleteActions } from "./store/queries";
import type { BgAgentRegistryStoreDeps } from "./store/types";

export {
  type BackgroundAgentBotGrantDto,
  type BackgroundAgentDto,
  BG_AGENT_CREDENTIAL_PROVIDERS,
  type BgAgentCredentialSlot,
  type BgAgentEndpointOptions,
  type BgAgentRegistryStoreDeps,
  type CreateBackgroundAgentInput,
  CreateBackgroundAgentInputSchema,
  type UpdateBackgroundAgentInput,
  UpdateBackgroundAgentInputSchema,
} from "./store/types";
export { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor };

export type BgAgentRegistryStore = ReturnType<
  typeof createBgAgentRegistryStore
>;

export function createBgAgentRegistryStore(deps: BgAgentRegistryStoreDeps) {
  return {
    ...createQueryAndDeleteActions(deps),
    ...createMutationActions(deps),
    ...createCredentialActions(deps),
    ...createGrantActions(deps),
  };
}
