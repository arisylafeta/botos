/**
 * Leaf types and query keys shared across plugin queries, mutations, and desktop consent hooks.
 *
 * Kept free of imports from sibling plugin modules so queries, mutations, and `confirm-on-return`
 * form a strict DAG.
 */

/**
 * One value Composio wants from the person connecting, as Composio itself describes it.
 *
 * Declared here rather than guessed at a form: the vendor publishes the list per app, `secret` says
 * which one to mask, and `help` is written for the person filling it in. `name` goes back on the
 * wire verbatim and is never shown.
 */
export type BrokerField = {
  name: string;
  label: string;
  help: string;
  required: boolean;
  secret: boolean;
  default?: string;
};

export const pluginKeys = {
  all: ["plugins"] as const,
  forAgent: (agentId: string) => ["plugins", "for-agent", agentId] as const,
  connections: () => ["plugins", "connections"] as const,
  sharedConnection: (serverId: string) =>
    ["plugins", "shared-connection", serverId] as const,
  siblings: (serverId: string) => ["plugins", "siblings", serverId] as const,
  accounts: (serverId: string) => ["plugins", "accounts", serverId] as const,
};
