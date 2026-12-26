/**
 * Fail-closed read-only boundary enforced at tool dispatch for proactive runs.
 * Anything not positively in the person's check-in reads or OpenBot's own reads is refused.
 */
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { AuditInitiator } from "../audit";
import { REFUSAL_MARKER } from "../plugins/tools";
import { isProactiveInitiator } from "./initiator";
import {
  type CheckInReads,
  type CheckInScope,
  PROACTIVE_OWN_READS,
} from "./scope-types";

export {
  isProactiveInitiator,
  PROACTIVE_INITIATOR_PREFIX,
  proactiveInitiator,
  proactiveRunIdOf,
} from "./initiator";
export { PROACTIVE_OWN_READS } from "./scope-types";

const ownRead = (name: string) => PROACTIVE_OWN_READS.has(name);

function refused(name: string) {
  return `${REFUSAL_MARKER} ${name} is not available during a check-in, which can only read what the person connected. If something needs doing, raise it as a next step instead.`;
}

/** Narrows a run's granted tool loader for a proactive initiator, re-checking scope on every call. */
export function restrictToolsForRun(
  initiator: AuditInitiator | undefined,
  actorId: string,
  load: (botId: string) => Promise<GrantedTool[]>,
  scope: CheckInScope,
): (botId: string) => Promise<GrantedTool[]> {
  if (!isProactiveInitiator(initiator)) return load;
  const allowedIn = (reads: CheckInReads, tool: GrantedTool) =>
    ownRead(tool.name) || reads.has(tool.ref);
  return async (botId) => {
    const [tools, reads] = await Promise.all([
      load(botId),
      scope(actorId, botId),
    ]);
    return tools
      .filter((tool) => allowedIn(reads, tool))
      .map((tool) => ({
        ...tool,
        execute: async (input: unknown) => {
          if (!allowedIn(await scope(actorId, botId), tool))
            return refused(tool.name);
          return tool.execute(input);
        },
      }));
  };
}

/** Disables Bot/person coordination tools for proactive runs. */
export function restrictCoordinationForRun<A extends unknown[], R>(
  initiator: AuditInitiator | undefined,
  coordination: (...args: A) => Promise<R[]>,
): (...args: A) => Promise<R[]> {
  if (!isProactiveInitiator(initiator)) return coordination;
  return async () => [];
}

/** Remote Bot callback guard: returns a refusal for disallowed proactive calls, or null to continue. */
export async function guardProactiveCallback(
  input: {
    name: string;
    botId: string;
    actorId: string;
    initiator?: AuditInitiator | null;
    run?: { initiator?: AuditInitiator | null } | null;
  },
  scope: CheckInScope,
): Promise<{ text: string; isError: true } | null> {
  const initiator = input.initiator ?? input.run?.initiator ?? undefined;
  if (!isProactiveInitiator(initiator)) return null;
  if (ownRead(input.name)) return null;
  let reads: CheckInReads;
  try {
    reads = await scope(input.actorId, input.botId);
  } catch {
    return { text: refused(input.name), isError: true };
  }
  return reads.has(input.name)
    ? null
    : { text: refused(input.name), isError: true };
}

/** Hidden refusal stubs for tools a proactive run was not granted. */
export function refusalsFor(names: readonly string[]) {
  return names.map((name) => ({
    hidden: true as const,
    definition: {
      name,
      description: "Not available during background research.",
      parameters: { type: "object", properties: {} },
    },
    execute: async () => refused(name),
  }));
}
