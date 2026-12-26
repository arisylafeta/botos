import { defineTool, type ToolContext, z } from "@openbot/toolkit/tool";
import type { HostAccessBroker } from "../../host-access/broker";

export type HostAccessToolDeps = {
  readonly broker: HostAccessBroker;
  readonly botId: string;
  readonly onDispatch?: (op: string, grantId?: string) => Promise<void>;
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

export default defineTool({
  name: "host_access",
  label: "Access local host folder",
  toolset: "host",
  deferred: true,
  description:
    "Access explicitly granted local host folders (list folders/files, read/write files, or run owner-confirmed commands).",
  promptSnippet:
    "Inspect, edit, or run commands in an owner-granted host folder.",
  promptGuidelines: [
    "Call operation 'list_folders' first to discover grantId values.",
    "Writes and shell commands require native owner approval.",
  ],
  access: "destructive",
  actionKind: "deleting",
  input: hostAccessInputSchema,
  async execute(args, ctx: ToolContext<HostAccessToolDeps>) {
    const actorId = ctx.scope.actorId;
    const { broker, botId, onDispatch } = ctx.deps;
    const status = broker.statusFor(actorId);
    const grants = status.grants.filter((g) => g.botId === botId && !g.revoked);
    if (args.operation === "list_folders") {
      const payload = {
        connected: status.connected,
        folders: grants.map((g) => ({
          grantId: g.id,
          displayName: g.displayName,
        })),
      };
      return { content: JSON.stringify(payload), details: payload };
    }
    if (!args.grantId) {
      throw new Error("grantId is required for host operations.");
    }
    const hooks = {
      onDispatch: () =>
        onDispatch?.(args.operation, args.grantId) ?? Promise.resolve(),
    };
    const req =
      args.operation === "list_files"
        ? {
            kind: "list_files" as const,
            botId,
            actorId,
            grantId: args.grantId,
            relativePath: args.path ?? ".",
          }
        : args.operation === "read_file"
          ? {
              kind: "read_file" as const,
              botId,
              actorId,
              grantId: args.grantId,
              relativePath: args.path ?? "",
            }
          : args.operation === "write_file"
            ? {
                kind: "write_file" as const,
                botId,
                actorId,
                grantId: args.grantId,
                relativePath: args.path ?? "",
                content: args.content ?? "",
              }
            : {
                kind: "run_command" as const,
                botId,
                actorId,
                grantId: args.grantId,
                relativePath: args.path,
                command: args.command ?? "",
                writable: args.writable === true,
              };
    const result = await broker.callHost(req, hooks);
    const content =
      typeof result === "string" ? result : JSON.stringify(result ?? {});
    return { content, details: result };
  },
});
