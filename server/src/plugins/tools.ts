import { DESTRUCTIVE_TOOL_NOTE } from "@openbot/shared/bot-prompt";
import { addressedTo } from "@openbot/shared/connect-prompt";
import { type GrantedTool, parametersFor } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ApprovalRefusedError } from "../approvals/types";
import type { AuditInitiator } from "../audit";
import { markUntrusted } from "../untrusted-content";
import { withAccountArgument } from "./account-argument";
import { appCallsOfRun, sameArguments } from "./run-calls";
import type { SelectableSkill } from "./selection";
import {
  isDeploymentFault,
  PluginRefusedError,
  type PluginStore,
} from "./store";

export {
  type BotApp,
  grantedToolGuidance,
  holdsWebSearch,
} from "./tools-guidance";

export const REFUSAL_MARKER = "Refused.";

export function vendorAnswer(result: { text: string; isError: boolean }) {
  return result.isError
    ? `The vendor reported an error:\n${markUntrusted(result.text, "connector error")}`
    : markUntrusted(result.text, "connector result");
}

export function connectedSystems(
  servers: readonly { id: string; tools: readonly unknown[] }[],
): string[] {
  return servers
    .filter((server) => server.tools.length > 0)
    .map((server) => server.id);
}

function failedCall(error: unknown, botId: string): string {
  if (
    error instanceof PluginRefusedError ||
    error instanceof ApprovalRefusedError
  ) {
    return `${REFUSAL_MARKER} ${addressedTo(error.message, botId)}`;
  }
  if (isDeploymentFault(error)) return "That tool could not be called.";
  return error instanceof Error
    ? `That tool could not be called: ${error.message}`
    : "That tool could not be called.";
}

export async function grantedTools(options: {
  store: PluginStore;
  botId: string;
  actorId: string;
  initiator?: AuditInitiator;
  credentialActorFor?: (ref: string) => Promise<string>;
}): Promise<GrantedTool[]> {
  const { store, botId, actorId, initiator, credentialActorFor } = options;
  const granted = await store.listForAgent(botId);
  const servers = [
    ...new Set(granted.tools.map((tool) => tool.ref.split("/")[0] ?? "")),
  ].filter(Boolean);
  const opensAsFor = new Map<string, string>();
  for (const tool of granted.tools) {
    opensAsFor.set(
      tool.ref,
      credentialActorFor ? await credentialActorFor(tool.ref) : actorId,
    );
  }
  const choicesByPerson = new Map<
    string,
    Awaited<ReturnType<PluginStore["accountChoicesForServers"]>>
  >();
  for (const person of new Set(opensAsFor.values())) {
    let held: Awaited<ReturnType<PluginStore["accountChoicesForServers"]>>;
    try {
      held = await store.accountChoicesForServers(person, servers);
    } catch {
      held = new Map();
    }
    choicesByPerson.set(person, held);
  }
  const schemaFor = (tool: (typeof granted.tools)[number]) => {
    const server = tool.ref.split("/")[0] ?? "";
    const held = choicesByPerson
      .get(opensAsFor.get(tool.ref) ?? actorId)
      ?.get(server);
    return held
      ? withAccountArgument(tool.inputSchema, held.title, held.choices)
      : tool.inputSchema;
  };
  const calls = appCallsOfRun();
  return granted.tools.map((tool) => ({
    name: tool.toolName,
    ref: tool.ref,
    searchable: true as const,
    ...(tool.read ? { reads: true as const } : {}),
    initiator,
    description: tool.destructive
      ? [tool.description.trim(), DESTRUCTIVE_TOOL_NOTE]
          .filter(Boolean)
          .join("\n\n")
      : tool.description,
    parameters: parametersFor(schemaFor(tool)),
    execute: async (args: unknown) => {
      const callArgs =
        args && typeof args === "object" && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : {};
      const key = tool.read ? `${tool.ref} ${sameArguments(callArgs)}` : null;
      return calls.call(key, async () => {
        try {
          const result = await store.callTool({
            ref: tool.ref,
            args: callArgs,
            botId,
            actorId,
            ...(initiator ? { initiator } : {}),
            ...(credentialActorFor
              ? { credentialActorId: await credentialActorFor(tool.ref) }
              : {}),
          });
          return { text: vendorAnswer(result), reusable: !result.isError };
        } catch (error) {
          if (error instanceof HeadlessToolSuspension) throw error;
          return { text: failedCall(error, botId), reusable: false };
        }
      });
    },
  }));
}

export async function grantedSkills(options: {
  store: PluginStore;
  botId: string;
}): Promise<SelectableSkill[]> {
  const granted = await options.store.listForAgent(options.botId);
  return granted.skills.map((skill) => ({
    slug: skill.slug,
    title: skill.title,
    summary: skill.summary,
    tools: skill.tools,
    instructions: skill.instructions,
  }));
}
