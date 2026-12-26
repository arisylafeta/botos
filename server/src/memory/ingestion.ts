import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { accessFor } from "../plugins/access";
import type { Decides } from "../plugins/broker";
import { catalogueEntry } from "../plugins/catalogue";
import { asksForArguments } from "../plugins/composio";
import { type AccountAnswer, accountFor } from "../plugins/shared-accounts";
import { PluginRefusedError, type PluginStore } from "../plugins/store";
import { normalizeConnectorRecords, quoteMemoryContext } from "./records";
import {
  type DefaultSourceCandidate,
  type MemoryIngestion,
  MemoryRefusedError,
  type MemorySource,
  type MemoryStore,
  parseMemorySourceInput,
} from "./types";

export { normalizeConnectorRecords, quoteMemoryContext } from "./records";
export type { DefaultSourceCandidate, MemoryIngestion } from "./types";

type SourceTool = {
  ref: string;
  name: string;
  effect: "read" | "write";
  destructive: boolean;
  inputSchema: Record<string, unknown>;
};

/** Names that read records a person would recognize as their work, best first. */
const CONTENT_READS: readonly [RegExp, number][] = [
  [/search/, 3],
  [/recent|list|fetch/, 2],
  [/get|find|query|read/, 1],
];
/** Names that read the app's own bookkeeping rather than the person's records. */
const BOOKKEEPING =
  /label|tag|setting|config|profile|schema|field|type|status|permission|webhook|template|quota|usage/;

/**
 * Selects a connected app's default read-only zero-argument memory source tool.
 */
export function defaultSourceTool<T extends SourceTool>(tools: T[]): T | null {
  const score = (name: string) => {
    const lower = name.toLowerCase();
    const content =
      CONTENT_READS.find(([pattern]) => pattern.test(lower))?.[1] ?? 0;
    return content - (BOOKKEEPING.test(lower) ? 4 : 0);
  };
  const runnable = tools.filter(
    (tool) =>
      tool.effect === "read" &&
      !tool.destructive &&
      !asksForArguments(tool.inputSchema),
  );
  runnable.sort(
    (a, b) =>
      score(b.name) - score(a.name) ||
      a.name.length - b.name.length ||
      a.name.localeCompare(b.name),
  );
  return runnable[0] ?? null;
}

export function createMemoryIngestion(options: {
  store: MemoryStore;
  plugins: PluginStore;
  canUseBot?: (ownerUserId: string, botId: string) => Promise<boolean>;
}): MemoryIngestion {
  const { store, plugins } = options;
  const mayUse = async (ownerUserId: string, botId: string) =>
    options.canUseBot
      ? options.canUseBot(ownerUserId, botId)
      : (await plugins.agentOwner(botId)) === ownerUserId;

  async function authorize(
    source: Pick<MemorySource, "ownerUserId" | "agentId" | "toolRef">,
  ) {
    if (!(await mayUse(source.ownerUserId, source.agentId)))
      throw new MemoryRefusedError("Choose one of your Bots for this source.");
    const [grants, servers] = await Promise.all([
      plugins.listForAgent(source.agentId),
      plugins.listServers(),
    ]);
    if (!grants.tools.some((tool) => tool.ref === source.toolRef))
      throw new MemoryRefusedError(
        "This Bot no longer has access to the source. Restore its permission or choose another source.",
      );
    const server = servers.find((entry) =>
      entry.tools.some((tool) => tool.ref === source.toolRef),
    );
    const tool = server?.tools.find((entry) => entry.ref === source.toolRef);
    if (!server || !tool || tool.effect !== "read" || tool.destructive)
      throw new MemoryRefusedError(
        "Memory sources must use a read-only connected app action.",
      );
    const access = accessFor(server, catalogueEntry(server.id));
    if (
      access.credential === "person-oauth" &&
      !(await plugins.connectionsFor(source.ownerUserId)).some(
        (connection) => connection.serverId === server.id,
      )
    )
      throw new MemoryRefusedError("Reconnect this app to use its memories.");
    if (access.credential === "brokered") {
      const account = accountFor(server, source.ownerUserId);
      type _MemoryAccountDecides = Decides<
        AccountAnswer["kind"],
        {
          none: "reads with no account at all";
          person: "needs the owner's own connection";
          deployment: "needs the deployment's shared connection";
          ambiguous: "refused with accountFor's sentence";
        }
      >;
      if (account.kind === "ambiguous")
        throw new MemoryRefusedError(account.message);
      if (
        account.kind === "deployment" &&
        !(await plugins.deploymentConnectionFor(server.id))
      ) {
        throw new MemoryRefusedError(
          `${server.title} uses a shared account, and nobody has connected it yet. Ask an admin to connect it.`,
        );
      }
      if (
        account.kind === "person" &&
        !(await plugins.brokeredConnectionsFor(source.ownerUserId)).some(
          (connection) => connection.serverId === server.id,
        )
      ) {
        throw new MemoryRefusedError("Reconnect this app to use its memories.");
      }
    }
    return tool;
  }

  function syncRefusal(text: string): string {
    const prompt = readConnectPrompt(text);
    if (!prompt) return text;
    switch (prompt.reason) {
      case "shared":
        return `The shared ${prompt.title} account isn't connected. An admin has to connect it before this source can sync.`;
      case "reconnect":
        return `Your ${prompt.title} account needs reconnecting. Reconnect it under Connections, then sync again.`;
      default:
        return `Your ${prompt.title} account is not connected. Connect it under Connections, then sync again.`;
    }
  }

  async function sync(ownerUserId: string, id: string) {
    await store.getSource(ownerUserId, id);
    const source = await store.claimSync(ownerUserId, id);
    if (!source)
      throw new MemoryRefusedError(
        "This source is disabled or already syncing.",
      );
    try {
      await authorize(source);
      const result = await plugins.callTool({
        ref: source.toolRef,
        args: source.args,
        botId: source.agentId,
        actorId: ownerUserId,
        initiator: { kind: "memory", id: source.id },
      });
      if (result.isError)
        throw new MemoryRefusedError(
          "The connected app could not be read. Check its connection and source settings.",
        );
      const records = normalizeConnectorRecords(result.text);
      await store.completeSync(ownerUserId, id, records);
      return {
        imported: records.length,
        source: await store.getSource(ownerUserId, id),
      };
    } catch (error) {
      const message =
        error instanceof PluginRefusedError
          ? syncRefusal(error.message)
          : error instanceof MemoryRefusedError
            ? error.message
            : "The source could not sync. Try again or check the connected app.";
      await store.failSync(ownerUserId, id, message);
      throw error;
    }
  }

  async function eligibleSources(ownerUserId: string, botId: string) {
    const sources = (await store.sources(ownerUserId)).filter(
      (source) =>
        source.enabled &&
        source.agentId === botId &&
        (source.syncStatus === "succeeded" ||
          (source.syncStatus === "running" &&
            source.lastSyncAt !== null &&
            !source.syncError)),
    );
    const eligible: string[] = [];
    for (const source of sources) {
      try {
        await authorize(source);
        eligible.push(source.id);
      } catch (error) {
        if (
          !(error instanceof MemoryRefusedError) &&
          !(error instanceof PluginRefusedError)
        )
          throw error;
        await store.failSync(ownerUserId, source.id, error.message);
      }
    }
    return eligible;
  }

  async function formedFor(botId: string) {
    const grants = await plugins.listForAgent(botId);
    return {
      botId,
      heldServerIds: new Set(
        grants.tools.map((tool) => tool.ref.split("/")[0] ?? ""),
      ),
    };
  }

  return {
    authorize,
    async createSource(ownerUserId: string, input: unknown) {
      const parsed = parseMemorySourceInput(input);
      await authorize({ ...parsed, ownerUserId });
      const source = await store.createSource(ownerUserId, parsed);
      return sync(ownerUserId, source.id);
    },
    sync,
    async syncDue() {
      for (const source of await store.dueSources()) {
        try {
          await sync(source.ownerUserId, source.id);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "memory-sync-error",
              error: error instanceof Error ? error.name : "UnknownError",
              context: { sourceId: source.id },
              timestamp: new Date().toISOString(),
            }),
          );
        }
      }
    },
    async recall(ownerUserId: string, botId: string, search = "") {
      return store.retrieve(
        ownerUserId,
        await eligibleSources(ownerUserId, botId),
        search.slice(0, 200),
        await formedFor(botId),
      );
    },
    async contextFor(ownerUserId: string, botId: string) {
      return quoteMemoryContext(
        await store.retrieve(
          ownerUserId,
          await eligibleSources(ownerUserId, botId),
          "",
          await formedFor(botId),
        ),
      );
    },
    async defaultSourceCandidates(
      ownerUserId: string,
      botId: string,
    ): Promise<DefaultSourceCandidate[]> {
      if (!(await mayUse(ownerUserId, botId))) return [];
      const grants = await plugins.listForAgent(botId);
      const servers = await plugins.listServers();
      const personal = await plugins.connectionsFor(ownerUserId);
      const brokered = await plugins.brokeredConnectionsFor(ownerUserId);
      const connected = new Set(
        [...personal, ...brokered].map((connection) => connection.serverId),
      );
      const allowed = new Set(grants.tools.map((tool) => tool.ref));
      const candidates: DefaultSourceCandidate[] = [];
      for (const server of servers) {
        if (!connected.has(server.id)) continue;
        let reachedAs: string;
        try {
          reachedAs = accessFor(server, catalogueEntry(server.id)).reachedAs;
        } catch {
          continue;
        }
        if (reachedAs !== "person") continue;
        const tool = defaultSourceTool(
          server.tools.filter((entry) => allowed.has(entry.ref)),
        );
        if (!tool) continue;
        try {
          await authorize({ ownerUserId, agentId: botId, toolRef: tool.ref });
        } catch (error) {
          if (
            error instanceof MemoryRefusedError ||
            error instanceof PluginRefusedError
          )
            continue;
          throw error;
        }
        candidates.push({
          serverId: server.id,
          toolRef: tool.ref,
          title: `${server.title}: ${tool.name}`,
        });
      }
      return candidates;
    },
    async availableSources(ownerUserId: string, botId: string) {
      if (!(await mayUse(ownerUserId, botId)))
        throw new MemoryRefusedError("Choose one of your Bots.");
      const [grants, servers] = await Promise.all([
        plugins.listForAgent(botId),
        plugins.listServers(),
      ]);
      const allowed = new Set(grants.tools.map((tool) => tool.ref));
      return servers.flatMap((server) =>
        server.tools
          .filter(
            (tool) =>
              allowed.has(tool.ref) &&
              tool.effect === "read" &&
              !tool.destructive,
          )
          .map((tool) => ({
            ref: tool.ref,
            title: `${server.title}: ${tool.name}`,
            inputSchema: tool.inputSchema,
            description: tool.description,
          })),
      );
    },
  };
}
