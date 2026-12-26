import { defineTool, z } from "@openbot/toolkit/tool";
import type { AuditInitiator, AuditStore } from "../../audit";
import type { HostAccessBroker } from "../../host-access/broker";
import { hostAccessTools } from "../../host-access/tools";
import { REFUSAL_MARKER } from "../../plugins/tools";

export type HostAccessDeps = {
  readonly broker: HostAccessBroker;
  readonly botId: string;
  readonly actorId?: string;
  readonly auditStore?: AuditStore;
  readonly initiator?: AuditInitiator;
};

export const hostAccessInputSchema = z
  .object({
    operation: z.enum([
      "list_folders",
      "list_files",
      "read_file",
      "write_file",
      "run_command",
    ]),
    grantId: z.string().min(1).optional(),
    path: z.string().optional(),
    content: z.string().optional(),
    command: z.string().min(1).optional(),
    writable: z.boolean().optional(),
  })
  .strict();

const TOOL_NAME_BY_OP: Record<
  z.infer<typeof hostAccessInputSchema>["operation"],
  string
> = {
  list_folders: "host_list_folders",
  list_files: "host_list_files",
  read_file: "host_read_file",
  write_file: "host_write_file",
  run_command: "host_run_command",
};

export default defineTool<typeof hostAccessInputSchema, HostAccessDeps>({
  name: "host_access",
  label: "Access local host folder",
  toolset: "host",
  deferred: true,
  description:
    "List, read, write, or run an owner-approved command inside a host folder granted by the user via Supabots Desktop.",
  promptSnippet:
    "Inspect, edit, or run commands in an owner-granted host folder.",
  promptGuidelines: [
    "Call operation 'list_folders' first to discover grantId values.",
    "Writes and shell commands require native owner approval.",
  ],
  access: "destructive",
  actionKind: "deleting",
  input: hostAccessInputSchema,
  async execute(args, ctx) {
    const tools = hostAccessTools({
      broker: ctx.deps.broker,
      botId: ctx.deps.botId,
      actorId: ctx.deps.actorId ?? ctx.scope.actorId,
      auditStore: ctx.deps.auditStore,
      initiator: ctx.deps.initiator,
    });
    const targetName = TOOL_NAME_BY_OP[args.operation];
    const tool = tools.find((t) => t.name === targetName);
    if (!tool) {
      return {
        content: `${REFUSAL_MARKER} Host folder operation "${args.operation}" is unavailable while the desktop is offline or no folder is granted.`,
      };
    }
    const { operation: _, ...payload } = args;
    const content = await tool.execute(payload, { signal: ctx.signal });
    return { content };
  },
});
