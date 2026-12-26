import type {
  ComposioBroker,
  ConnectedAppBroker,
} from "../../../server/src/plugins/broker";
import { accountMethods } from "./client/accounts";
import { actionsFor } from "./client/actions";
import { consentMethods } from "./client/consent";
import { createClientContext } from "./client/context";
import { directoryMethods } from "./client/directory";
import { fieldMethods } from "./client/fields";
import type { ComposioVendor } from "./client/model";
import { instantiateComposio } from "./sdk";
import type { ComposioActions } from "./transport";

export type { ComposioVendor } from "./client/model";

export function buildComposioClient(
  vendor: ComposioVendor,
  now: () => number = Date.now,
): { actions: ComposioActions; broker: ConnectedAppBroker } {
  const context = createClientContext(vendor, now);
  const actions = actionsFor(context);
  const broker: ComposioBroker = {
    ...directoryMethods(context),
    ...consentMethods(context, actions),
    ...fieldMethods(context),
    ...accountMethods(context),
  };
  return { actions, broker };
}

export function createComposioClient(apiKey: string): {
  actions: ComposioActions;
  broker: ConnectedAppBroker;
} {
  const composio = instantiateComposio({
    apiKey,
    allowTracking: false,
    disableVersionCheck: true,
  });
  const client = composio.getClient();
  return buildComposioClient({
    tools: {
      list: (query) => client.tools.list(query),
      getRawComposioToolBySlug: (slug, options) =>
        composio.tools.getRawComposioToolBySlug(slug, options),
      execute: (slug, body) => composio.tools.execute(slug, body),
    },
    toolkits: {
      list: (query) => client.toolkits.list(query),
      retrieve: (slug) => client.toolkits.retrieve(slug),
    },
    authConfigs: {
      list: (query) => composio.authConfigs.list(query),
      create: (toolkit, options) =>
        composio.authConfigs.create(toolkit, options),
      delete: (id, params) => client.authConfigs.delete(id, params),
    },
    connectedAccounts: {
      list: (query) => composio.connectedAccounts.list(query),
      link: (userId, authConfigId, options) =>
        composio.connectedAccounts.link(userId, authConfigId, options),
      create: (body) => client.connectedAccounts.create(body),
      delete: (id, params) => client.connectedAccounts.delete(id, params),
    },
  });
}
