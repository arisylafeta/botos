import { randomUUID } from "node:crypto";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { brandOrgScope } from "@openbot/toolkit/tool";
import { z } from "zod";
import {
  ApprovalAlreadyAnsweredError,
  ApprovalRefusedError,
} from "../approvals/types";
import {
  type AuditEventType,
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import { currentEdition } from "../edition";
import { REFUSAL_MARKER } from "../plugins/tools";
import hostAccessTool from "../tools/host/host_access.tool";
import { type HostAccessBroker, HostAccessRefusedError } from "./broker";

const empty = z.object({});
const grantPath = z.object({
  grantId: z.string().min(1),
  path: z.string().optional(),
});
const readFile = z.object({
  grantId: z.string().min(1),
  path: z.string().min(1),
});
const writeFile = z.object({
  grantId: z.string().min(1),
  path: z.string().min(1),
  content: z.string(),
});
const runCommand = z.object({
  grantId: z.string().min(1),
  path: z.string().optional(),
  command: z.string().min(1),
  writable: z.boolean().optional(),
});

export const DENIED_ON_DESKTOP: ReadonlySet<string> = new Set([
  "Declined in Supabots Desktop.",
  "Declined in OpenBot Desktop.",
  "The local owner denied this operation.",
]);

type Outcome = "allowed" | "refused" | "failed" | "stopped";
const EVENT_FOR: Record<Outcome, AuditEventType> = {
  allowed: "computer.action_allowed",
  refused: "computer.action_refused",
  failed: "computer.action_failed",
  stopped: "computer.action_stopped",
};

type HostAudit = {
  auditStore?: AuditStore;
  initiator?: AuditInitiator;
  actorId: string;
  botId: string;
  operation: string;
  grantId?: string;
  folder?: string;
  file?: string;
  command?: string;
};

async function auditHostAccess(
  options: HostAudit,
  input: { outcome: Outcome; attempt?: string; reason?: string },
) {
  if (!options.auditStore) return;
  const reason = input.reason?.slice(0, 240);
  await recordAuditEvent(options.auditStore, {
    eventType: EVENT_FOR[input.outcome],
    targetType: "host_access",
    ...(options.grantId ? { targetId: options.grantId } : {}),
    actorUserId: options.actorId,
    ...(options.initiator ? { initiator: options.initiator } : {}),
    payload: {
      action: `host/${options.operation}`,
      bot: options.botId,
      actor: options.actorId,
      ...(options.grantId ? { grant: options.grantId } : {}),
      ...(options.folder ? { folder: options.folder } : {}),
      ...(options.file ? { file: options.file } : {}),
      ...(options.command ? { command: options.command } : {}),
      ...(input.attempt ? { attempt: input.attempt } : {}),
      ...(input.outcome === "refused" &&
      ((input.reason !== undefined && DENIED_ON_DESKTOP.has(input.reason)) ||
        input.reason === DECLINED_BY_PERSON)
        ? { refusal: "person_declined" }
        : {}),
      ...(input.outcome === "refused" && reason ? { reason } : {}),
      ...((input.outcome === "failed" || input.outcome === "stopped") && reason
        ? { failure: reason }
        : {}),
    },
  });
}

async function runHostOp(
  audit: HostAudit,
  broker: HostAccessBroker,
  input: Parameters<typeof hostAccessTool.execute>[0],
): Promise<string> {
  let attempt: string | undefined;
  try {
    const out = await hostAccessTool.execute(input, {
      scope: brandOrgScope({
        orgId: "default",
        actorId: audit.actorId,
        role: "user",
      }),
      signal: new AbortController().signal,
      safeFetch: fetch,
      deps: {
        broker,
        botId: audit.botId,
        onDispatch: async () => {
          attempt = randomUUID();
          await auditHostAccess(audit, { outcome: "allowed", attempt });
        },
      },
    });
    return out.content;
  } catch (error) {
    if (error instanceof HeadlessToolSuspension) throw error;
    const reason =
      error instanceof Error ? error.message : "That host operation failed.";
    if (!(error instanceof ApprovalAlreadyAnsweredError)) {
      await auditHostAccess(audit, {
        outcome:
          error instanceof HostAccessRefusedError
            ? reason.toLowerCase().includes("stop")
              ? "stopped"
              : "refused"
            : error instanceof ApprovalRefusedError
              ? "refused"
              : "failed",
        ...(attempt ? { attempt } : {}),
        reason,
      });
    }
    return error instanceof HostAccessRefusedError
      ? `${REFUSAL_MARKER} ${error.message}`
      : `That host operation could not be completed: ${reason}`;
  }
}

export function noFolders(): string {
  return currentEdition() === "personal"
    ? "This Bot has no folders it can read right now. Folder access ends when you stop Supabots. To give it a folder, use Choose folder in Settings → Computer."
    : "This Bot has no folders it can read right now. Folder access ends when Supabots stops. An admin gives a Bot a folder with Choose folder in Admin → Computers.";
}

export const hostAccessTools = (options: {
  broker: HostAccessBroker;
  botId: string;
  actorId: string;
  auditStore?: AuditStore;
  initiator?: AuditInitiator;
}): GrantedTool[] => {
  const { broker, botId, actorId } = options;
  const status = broker.statusFor(actorId);
  const grants = status.grants.filter((g) => g.botId === botId && !g.revoked);
  const audit = (
    operation: string,
    grantId?: string,
    target: { file?: string; command?: string } = {},
  ): HostAudit => {
    const folder = grants.find((g) => g.id === grantId)?.displayName;
    return {
      auditStore: options.auditStore,
      initiator: options.initiator,
      actorId,
      botId,
      operation,
      ...(grantId ? { grantId } : {}),
      ...(folder ? { folder } : {}),
      ...(target.file && target.file !== "." ? { file: target.file } : {}),
      ...(target.command ? { command: target.command } : {}),
    };
  };

  const tools: GrantedTool[] = [
    {
      name: "host_list_folders",
      ref: "host-access/list_folders",
      description:
        "List the host folders this person has explicitly granted to this Bot, including the grantId to use with host file and command tools.",
      parameters: empty,
      execute: async () => {
        if (grants.length === 0) {
          const reason = noFolders();
          await auditHostAccess(audit("list_folders"), {
            outcome: "refused",
            reason,
          });
          return `${REFUSAL_MARKER} ${reason}`;
        }
        await auditHostAccess(audit("list_folders"), { outcome: "allowed" });
        const out = await hostAccessTool.execute(
          { operation: "list_folders" },
          {
            scope: brandOrgScope({ orgId: "default", actorId, role: "user" }),
            signal: new AbortController().signal,
            safeFetch: fetch,
            deps: { broker, botId },
          },
        );
        return out.content;
      },
    },
  ];

  if (!status.connected || grants.length === 0) return tools;

  tools.push(
    {
      name: "host_list_files",
      ref: "host-access/list_files",
      description:
        "List files in a host folder this person granted to this Bot. First call host_list_folders for grantId values.",
      parameters: grantPath,
      execute: async (args) => {
        const p = grantPath.parse(args ?? {});
        return runHostOp(
          audit("list_files", p.grantId, { file: p.path }),
          broker,
          {
            operation: "list_files",
            grantId: p.grantId,
            path: p.path,
          },
        );
      },
    },
    {
      name: "host_read_file",
      ref: "host-access/read_file",
      description:
        "Read one file from a granted host folder. Use only paths relative to that folder.",
      parameters: readFile,
      execute: async (args) => {
        const p = readFile.parse(args ?? {});
        return runHostOp(
          audit("read_file", p.grantId, { file: p.path }),
          broker,
          {
            operation: "read_file",
            grantId: p.grantId,
            path: p.path,
          },
        );
      },
    },
    {
      name: "host_write_file",
      ref: "host-access/write_file",
      description:
        "Request an exact native-owner-confirmed file write in a granted host folder. The native app backs up the original and refuses unless the owner approves this operation.",
      parameters: writeFile,
      execute: async (args) => {
        const p = writeFile.parse(args ?? {});
        return runHostOp(
          audit("write_file", p.grantId, { file: p.path }),
          broker,
          {
            operation: "write_file",
            grantId: p.grantId,
            path: p.path,
            content: p.content,
          },
        );
      },
    },
    {
      name: "host_run_command",
      ref: "host-access/run_command",
      description:
        "Request an exact native-owner-confirmed shell command in the offline sandbox for a granted host folder. Set writable true only if the command needs write access; native still prompts before running.",
      parameters: runCommand,
      execute: async (args) => {
        const p = runCommand.parse(args ?? {});
        return runHostOp(
          audit("run_command", p.grantId, { command: p.command }),
          broker,
          {
            operation: "run_command",
            grantId: p.grantId,
            path: p.path,
            command: p.command,
            writable: p.writable,
          },
        );
      },
    },
  );
  return tools.map((tool) => ({ ...tool, initiator: options.initiator }));
};
