import type { DriverStartInput } from "../types";

export const SUPABOTS_CONTEXT_MARKER = "[SupaBots Background Context]";

export interface PromptEnvelopeOptions {
  /**
   * Optional MCP tool prefix used by gateways that namespace MCP tools
   * (e.g. `"mcp_supabots_"` for Hermes Gateway).
   */
  mcpToolPrefix?: string;
}

/**
 * Builds a single `[SupaBots Background Context]` instructions envelope for remote
 * gateway drivers without double-wrapping if `input.instructions` already includes
 * the canonical context block constructed by the runtime.
 */
export function buildBackgroundPromptEnvelope(
  input: DriverStartInput,
  options: PromptEnvelopeOptions = {},
): string {
  const existing = input.instructions?.trim();
  if (existing?.includes(SUPABOTS_CONTEXT_MARKER)) {
    return existing;
  }

  const prefix = options.mcpToolPrefix ?? "";
  const toolNames = [
    `${prefix}report_progress`,
    `${prefix}ask_bot`,
    `${prefix}deliver_result`,
    `${prefix}notify_bot`,
  ].join(", ");

  const botLabel = input.bot
    ? `${input.bot.name} (id: ${input.bot.id})`
    : "SupaBots (background session)";

  const lines = [
    SUPABOTS_CONTEXT_MARKER,
    `session_id: ${input.sessionId}`,
    `run_id: ${input.runId}`,
    `caller_bot: ${botLabel}`,
  ];
  if (input.bot) {
    lines.push(`bot_id: ${input.bot.id}`);
    lines.push(`bot_name: ${input.bot.name}`);
  }
  lines.push(
    `Reply instructions: You were messaged by ${botLabel}. To report progress, ask a clarifying question, or deliver your final answer directly to ${input.bot?.name ?? "the calling Bot"} in one call, invoke ${toolNames} with session_id="${input.sessionId}".`,
  );

  const envelope = lines.join("\n");
  return existing ? `${envelope}\n\n${existing}` : envelope;
}

/**
 * Combines the non-duplicated `[SupaBots Background Context]` envelope with `input.prompt`.
 */
export function buildBackgroundMessageText(
  input: DriverStartInput,
  options: PromptEnvelopeOptions = {},
): string {
  return `${buildBackgroundPromptEnvelope(input, options)}\n\n${input.prompt}`;
}
