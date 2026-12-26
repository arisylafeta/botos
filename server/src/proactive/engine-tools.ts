/**
 * Check-in repeat detection, prompt context shaping, outcome classification, catalogue lookup,
 * and per-run check-in headless actions (`suggest_next_step`, `clear_next_step`, `form_memory`).
 */
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { EmptyTurnError } from "@openbot/toolkit/turn-types";
import { z } from "zod";
import type { MemoryStore } from "../memory/store";
import { REFUSAL_MARKER } from "../plugins/tools";
import {
  type PriorItems,
  type ProactiveRead,
  type ProactiveStore,
  unreachedError,
} from "./store";
import {
  clearInputSchema,
  MAX_MEMORIES_PER_RUN,
  MAX_SUGGESTIONS_PER_RUN,
  ProactiveRefusedError,
  type ProactiveSetting,
  proactiveMemoryInputSchema,
  sameThing,
  suggestionInputSchema,
} from "./types";
import type { CheckInContext } from "./window";

const OWN_LISTED = 50;

export type ServerCatalogue = () => Promise<
  { id: string; title: string; tools: { ref: string }[] }[]
>;

/** Memoizes one catalogue listing per check-in run, retrying if a fetch fails. */
export function catalogueOnce(catalogue: {
  listServers: ServerCatalogue;
}): ServerCatalogue {
  let listed: ReturnType<ServerCatalogue> | undefined;
  return () => {
    listed ??= catalogue.listServers().catch((error: unknown) => {
      listed = undefined;
      throw error;
    });
    return listed;
  };
}

async function serverFor(catalogue: ServerCatalogue, ref: string) {
  return (await catalogue()).find((server) =>
    server.tools.some((tool) => tool.ref === ref),
  );
}

async function appOf(catalogue: ServerCatalogue, ref: string) {
  return (await serverFor(catalogue, ref))?.title ?? ref.split("/")[0] ?? ref;
}

function readMatching(reads: ProactiveRead[], named: string) {
  const spelled = named.startsWith("mcp__")
    ? named.slice(5).replace("__", "/")
    : named;
  return reads.find((read) => read.ref === named || read.ref === spelled);
}

/** Classifies a check-in run's ledger outcome and error from its turn result, raised count, and reads. */
export function outcomeOf(input: {
  thrown: unknown;
  raised: number;
  reads: number;
  unreached: readonly string[];
}): { outcome: "quiet" | "raised" | "failed"; error: string | null } {
  const { thrown } = input;
  const silent = thrown instanceof EmptyTurnError;
  if (thrown && !silent)
    return {
      outcome: "failed",
      error: thrown instanceof Error ? thrown.message : "The check-in failed.",
    };
  const missed =
    input.unreached.length > 0 ? unreachedError(input.unreached) : null;
  if (missed && input.raised === 0) return { outcome: "failed", error: missed };
  if (thrown instanceof EmptyTurnError && input.reads === 0)
    return { outcome: "failed", error: thrown.message };
  return input.raised > 0
    ? { outcome: "raised", error: missed }
    : { outcome: "quiet", error: null };
}

/** Extracts `agentId` and `channelId` strings from an unparsed setting payload. */
export function readScopeIds(
  input: unknown,
): { agentId: string; channelId: string } | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  if (
    typeof record.agentId !== "string" ||
    typeof record.channelId !== "string"
  )
    return null;
  return { agentId: record.agentId, channelId: record.channelId };
}

/**
 * Explains why a candidate item duplicates something open, tasked, or hidden across any of the
 * person's Bots without quoting another Bot's title; returns null when novel.
 */
export function repeatOf(
  prior: PriorItems,
  input: { agentId: string; title: string; sourceLink?: string | null },
): string | null {
  const same = (item: { title: string; sourceLink: string | null }) =>
    sameThing(input, item);
  const open = prior.open.find(same);
  if (open)
    return open.agentId === input.agentId
      ? `"${open.title}" is already raised and still open. Do not raise it again.`
      : "Another of their Bots already raised this, and it is still open. Do not raise it again.";
  const task = prior.tasks.find(same);
  if (task)
    return task.agentId === input.agentId
      ? `They already have a task for "${task.title}". Do not raise it again.`
      : "They already have a task for this from another of their Bots. Do not raise it again.";
  const hidden = prior.hidden.find(same);
  if (hidden)
    return hidden.agentId === input.agentId
      ? `They hid "${hidden.title}". Do not raise it, or anything like it, again.`
      : "They hid this when another of their Bots raised it. Do not raise it, or anything like it, again.";
  return null;
}

/** Filters prior items down to this Bot's own open, task, hidden, and started context. */
export function contextOf(prior: PriorItems, agentId: string): CheckInContext {
  const own = <T extends { agentId: string }>(items: T[]) =>
    items.filter((item) => item.agentId === agentId);
  return {
    open: own(prior.open)
      .slice(0, OWN_LISTED)
      .map(({ id, title }) => ({ id, title })),
    tasks: own(prior.tasks)
      .slice(0, OWN_LISTED)
      .map((task) => task.title),
    hidden: own(prior.hidden)
      .slice(0, OWN_LISTED)
      .map(({ title, sourceApp }) => ({ title, sourceApp })),
    started: prior.started.map((item) => item.title),
  };
}

/** Sorted titles of apps where every attempted read in this run failed. */
export async function unreachedAppsForRun(
  reads: ProactiveRead[],
  runId: string,
  store: Pick<ProactiveStore, "failedReadsFor">,
  catalogue: ServerCatalogue,
): Promise<string[]> {
  const serverOf = (ref: string) => ref.split("/")[0] ?? ref;
  const answered = new Set(reads.map((read) => serverOf(read.ref)));
  const failed = new Map<string, string>();
  for (const ref of await store.failedReadsFor(runId))
    if (!answered.has(serverOf(ref)) && !failed.has(serverOf(ref)))
      failed.set(serverOf(ref), ref);
  return [
    ...new Set(
      await Promise.all(
        [...failed.values()].map((ref) => appOf(catalogue, ref)),
      ),
    ),
  ].sort();
}

/** Assembles the per-run read-bounded check-in actions offered to the headless turn. */
export function assembleCheckInActions(
  deps: {
    store: Pick<
      ProactiveStore,
      "countSuggestions" | "readsFor" | "raise" | "clearSuggestion"
    >;
    memory?: Pick<MemoryStore, "formMemory">;
  },
  setting: ProactiveSetting,
  runId: string,
  catalogue: ServerCatalogue,
): HeadlessTool[] {
  const tool = <T>(
    name: string,
    description: string,
    schema: z.ZodType<T>,
    run: (input: T) => Promise<unknown>,
  ): HeadlessTool => ({
    definition: {
      name,
      description,
      parameters: z.toJSONSchema(schema) as Record<string, unknown>,
    },
    async execute(args) {
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        return `${REFUSAL_MARKER} ${parsed.error.issues[0]?.message ?? "Invalid arguments."}`;
      try {
        return JSON.stringify(await run(parsed.data));
      } catch (error) {
        if (error instanceof ProactiveRefusedError)
          return `${REFUSAL_MARKER} ${error.message}`;
        if (error instanceof Error && error.name.startsWith("Memory"))
          return `${REFUSAL_MARKER} ${error.message}`;
        throw error;
      }
    },
  });

  let memories = 0;
  const memory = deps.memory;
  return [
    tool(
      "suggest_next_step",
      "Raise one next step for the person, from something new you read in this check-in. They can start it as a task or hide it.",
      suggestionInputSchema,
      async (input) => {
        if (
          (await deps.store.countSuggestions(runId)) >= MAX_SUGGESTIONS_PER_RUN
        )
          throw new ProactiveRefusedError(
            `This check-in already raised ${MAX_SUGGESTIONS_PER_RUN} next steps.`,
          );
        const read = readMatching(
          await deps.store.readsFor(runId),
          input.sourceTool,
        );
        if (!read)
          throw new ProactiveRefusedError(
            "Name a tool you successfully read with in this check-in as sourceTool. A next step needs a source.",
          );
        const sourceApp = await appOf(catalogue, read.ref);
        const row = await deps.store.raise(
          {
            ownerUserId: setting.ownerUserId,
            agentId: setting.agentId,
            settingId: setting.id,
            runId,
            title: input.title,
            detail: input.detail,
            sourceApp,
            sourceRef: read.ref,
            sourceLink: input.sourceLink ?? null,
          },
          (prior) => repeatOf(prior, { ...input, agentId: setting.agentId }),
        );
        return { suggested: row.id };
      },
    ),
    tool(
      "clear_next_step",
      "Clear one of your earlier next steps, listed as still open, that no longer needs the person: it was answered, done or cancelled.",
      clearInputSchema,
      async (input) => {
        const cleared = await deps.store.clearSuggestion(
          setting.id,
          input.suggestionId,
        );
        if (!cleared)
          throw new ProactiveRefusedError(
            "That is not one of your next steps still open. Clear only an id listed as still open.",
          );
        return { cleared: cleared.id };
      },
    ),
    ...(memory
      ? [
          tool(
            "form_memory",
            "Remember a durable fact about the person or their work that you read in this run. Provenance is recorded from the read itself and the person reviews it.",
            proactiveMemoryInputSchema,
            async (input) => {
              if (memories >= MAX_MEMORIES_PER_RUN)
                throw new ProactiveRefusedError(
                  `This run already formed ${MAX_MEMORIES_PER_RUN} memories.`,
                );
              const read = readMatching(
                await deps.store.readsFor(runId),
                input.sourceTool,
              );
              if (!read)
                throw new ProactiveRefusedError(
                  "A memory needs a source: name a tool you successfully read with in this run.",
                );
              const server = await serverFor(catalogue, read.ref);
              memories += 1;
              return memory.formMemory(setting.ownerUserId, {
                agentId: setting.agentId,
                content: input.content,
                sourceApp: server?.title ?? read.ref.split("/")[0] ?? read.ref,
                sourceRef: read.ref,
                ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}),
                observedAt: read.at,
              });
            },
          ),
        ]
      : []),
  ];
}
