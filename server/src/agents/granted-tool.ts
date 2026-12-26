import { providerSafeSchema } from "@openbot/toolkit/schema";
import type { AuditInitiator } from "@openbot/toolkit/turn";
import { z } from "zod";

/** Where a call came from, for a tool that needs more than its arguments. */
export type ToolExecution = { toolCallId?: string; signal?: AbortSignal };

/** A tool a Bot holds, as the built-in runtime is handed it and executes it on the server. */
export type GrantedTool = {
  name: string;
  description: string;
  parameters: z.ZodType;
  execute: (args: unknown, execution?: ToolExecution) => Promise<string>;
  initiator?: AuditInitiator;
  concurrent?: true;
  searchable?: true;
  reads?: true;
  ref: string;
};

/**
 * A vendor's JSON Schema as something the model can be handed.
 */
export function parametersFor(inputSchema: Record<string, unknown>): z.ZodType {
  try {
    const converted = z.fromJSONSchema(
      providerSafeSchema(inputSchema) as Parameters<typeof z.fromJSONSchema>[0],
    );
    if (converted instanceof z.ZodObject) return converted;
  } catch {}
  return z.object({}).catchall(z.unknown());
}
