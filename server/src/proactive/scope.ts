/**
 * Resolves what a proactive check-in may read: only apps the person connected on their own
 * credential (`ownCredential` + `ownConnections`), only read-labelled tools (`labelledRead`),
 * and for Team Bots only tools landing in the person's own account without asking.
 */
import {
  type CheckInApp,
  type CheckInReads,
  type CheckInScope,
  type CheckInScopeDeps,
  PROACTIVE_OWN_READS,
} from "./scope-types";

export type {
  CheckInApp,
  CheckInReads,
  CheckInScope,
  CheckInScopeDeps,
  ScopeServer,
} from "./scope-types";

export function createCheckInScope(deps: CheckInScopeDeps): CheckInScope {
  return async (ownerUserId, agentId) => {
    const [servers, connected, landsInOwn] = await Promise.all([
      deps.catalogue.listServers(),
      deps.ownConnections(ownerUserId),
      deps.unaskedOwnAccount?.(ownerUserId, agentId) ?? null,
    ]);
    const reads = new Map<string, string>();
    for (const server of servers) {
      if (!server.ownCredential || !connected.has(server.id)) continue;
      for (const tool of server.tools) {
        if (!tool.labelledRead) continue;
        if (landsInOwn && !(await landsInOwn(tool.ref))) continue;
        reads.set(tool.ref, server.title);
      }
    }
    return reads;
  };
}

/** Apps among a Bot's tools that a check-in can read, preserving the Bot's tool order. */
export function appsOf(
  tools: readonly { ref: string }[],
  reads: CheckInReads,
): CheckInApp[] {
  const apps = new Map<string, string[]>();
  for (const tool of tools) {
    const title = reads.get(tool.ref);
    if (title === undefined) continue;
    apps.set(title, [...(apps.get(title) ?? []), tool.ref]);
  }
  return [...apps].map(([title, refs]) => ({ title, refs }));
}

/** Answers readable apps and denied tool names for a Bot from the check-in scope. */
export function checkInToolsFor(
  load: (
    ownerUserId: string,
  ) => (agentId: string) => Promise<readonly { ref: string; name: string }[]>,
  scope: CheckInScope,
) {
  const read = (ownerUserId: string, agentId: string) =>
    Promise.all([load(ownerUserId)(agentId), scope(ownerUserId, agentId)]);
  return {
    async readableApps(ownerUserId: string, agentId: string) {
      const [tools, reads] = await read(ownerUserId, agentId);
      return appsOf(tools, reads);
    },
    async deniedToolNames(ownerUserId: string, agentId: string) {
      const [tools, reads] = await read(ownerUserId, agentId);
      return tools
        .filter(
          (tool) => !reads.has(tool.ref) && !PROACTIVE_OWN_READS.has(tool.name),
        )
        .map((tool) => tool.name);
    },
  };
}
