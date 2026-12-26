import { and, eq } from "drizzle-orm";
import { currentApprovalContext } from "../../approvals/types";
import { type AuditInitiator, recordAuditEvent } from "../../audit";
import { withoutStatement } from "../../db/query-failure";
import { mcpTools, pluginGrants, vendorNameOf } from "../../db/schema";
import { isProactiveInitiator } from "../../proactive/initiator";
import { accountArgumentFor } from "../account-argument";
import { classifyTool, labelledRead, tokenHeaderFor } from "../catalogue";
import { VERSION_ARG } from "../connector-types";
import { fingerprintTool, McpToolDriftError } from "../mcp-integrity";
import { filedUnderPerson } from "../shared-accounts";
import { withReadRetries } from "../transient";
import { transportFor } from "../transport";
import type { AccountsRepo, PinnedAccount } from "./accounts-repo";
import { handleDisconnectedCallAccount } from "./calls-account-gone";
import { runCallGates } from "./calls-policy-gate";
import type { StoreContext } from "./context";
import { effectiveUrl, withoutEmptyOptionals } from "./tool-helpers";
import {
  type PluginDecision,
  type PluginKind,
  PluginRefusedError,
  UNATTRIBUTED_ACTOR,
} from "./types";

export class CallsRepo {
  constructor(
    private readonly ctx: StoreContext,
    private readonly accountsRepo: AccountsRepo,
  ) {}

  async decide(
    kind: PluginKind,
    ref: string,
    agentId: string,
  ): Promise<PluginDecision> {
    const [row] = await this.ctx.database
      .select()
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, kind),
          eq(pluginGrants.ref, ref),
          eq(pluginGrants.agentId, agentId),
        ),
      )
      .limit(1);
    if (!row) {
      return {
        allowed: false,
        reason:
          kind === "mcp"
            ? `This Bot has not been given the tool ${ref}.`
            : `This Bot has not been given the skill ${ref}.`,
      };
    }
    return { allowed: true };
  }

  async callTool(input: {
    ref: string;
    args: Record<string, unknown>;
    botId: string;
    actorId: string;
    initiator?: AuditInitiator;
    credentialActorId?: string;
    threadId?: string;
  }): Promise<{ text: string; isError: boolean }> {
    const {
      database,
      auditStore,
      injectedVendor,
      connectionTokenFor,
      requireServer,
      personAccountOf,
    } = this.ctx;

    const [serverId, ...rest] = input.ref.split("/");
    const toolName = rest.join("/");
    if (!serverId || !toolName) {
      throw new PluginRefusedError(`${input.ref} is not a tool.`, null);
    }
    const auditActor = input.actorId || UNATTRIBUTED_ACTOR;
    const decision = await this.decide("mcp", input.ref, input.botId);
    if (!decision.allowed) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          actor: auditActor,
          bot: input.botId,
          server: serverId,
          tool: toolName,
          refusal: "not_granted",
          reason: decision.reason,
        },
      });
      throw new PluginRefusedError(decision.reason, null);
    }

    const { row, entry, access, app } = await requireServer(serverId);
    const advertised = await database
      .select({
        name: mcpTools.name,
        vendorName: vendorNameOf(),
        description: mcpTools.description,
        inputSchema: mcpTools.inputSchema,
        effect: mcpTools.effect,
        destructive: mcpTools.destructive,
        unclassified: mcpTools.unclassified,
        declaredRead: mcpTools.declaredRead,
        version: mcpTools.version,
      })
      .from(mcpTools)
      .where(and(eq(mcpTools.serverId, serverId), eq(mcpTools.name, toolName)))
      .limit(1);

    const checkIn = isProactiveInitiator(input.initiator);
    if (
      checkIn &&
      !(
        access.ownCredential &&
        advertised[0] &&
        labelledRead(entry, toolName, advertised[0])
      )
    ) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          actor: auditActor,
          bot: input.botId,
          server: serverId,
          tool: toolName,
          refusal: "check_in_not_a_read",
        },
      });
      throw new PluginRefusedError(
        `${input.ref} is not available during a check-in, which can only read what the person connected.`,
        null,
      );
    }

    const effect = checkIn
      ? "read"
      : classifyTool(
          entry,
          toolName,
          advertised.length > 0,
          advertised[0]?.effect,
        );
    const args = withoutEmptyOptionals(
      input.args,
      advertised[0]?.inputSchema as Record<string, unknown> | undefined,
    );
    const accountArg =
      access.credential === "brokered"
        ? accountArgumentFor(
            advertised[0]?.inputSchema as Record<string, unknown> | undefined,
          )
        : null;
    const namedAccount =
      accountArg !== null && Object.hasOwn(args, accountArg)
        ? args[accountArg]
        : undefined;
    const callArgs =
      accountArg !== null && Object.hasOwn(args, accountArg)
        ? Object.fromEntries(
            Object.entries(args).filter(([key]) => key !== accountArg),
          )
        : args;
    const { [VERSION_ARG]: _dropped, ...modelArgs } = callArgs;
    const vendorArgs = advertised[0]?.version
      ? { ...modelArgs, [VERSION_ARG]: advertised[0].version }
      : modelArgs;

    let pinned: PinnedAccount | null = null;
    const opensAs = input.credentialActorId ?? input.actorId;
    if (access.credential === "brokered" && access.toolkit && opensAs) {
      if (app?.accountMode === "shared") {
        if (
          namedAccount !== undefined &&
          namedAccount !== null &&
          namedAccount !== ""
        ) {
          throw new PluginRefusedError(
            `${row.title} uses one shared account, so there's no account to choose. Leave the account out.`,
            null,
          );
        }
      } else {
        const person = await personAccountOf(opensAs);
        if (person.holder === "person") {
          try {
            pinned = await this.accountsRepo.book.pick({
              toolkit: access.toolkit,
              title: row.title,
              account: person,
              named: namedAccount,
            });
          } catch (error) {
            if (error instanceof PluginRefusedError) {
              await recordAuditEvent(auditStore, {
                eventType: "mcp.call_rejected",
                targetType: "mcp_tool",
                targetId: input.ref,
                ...(input.initiator ? { initiator: input.initiator } : {}),
                payload: {
                  actor: auditActor,
                  bot: input.botId,
                  server: serverId,
                  tool: toolName,
                  refusal: "unknown_account",
                },
              });
            }
            throw error;
          }
        }
      }
    }

    const { decided, gatedMode, approval } = await runCallGates(this.ctx, {
      ref: input.ref,
      serverId,
      toolName,
      botId: input.botId,
      actorId: input.actorId,
      auditActor,
      credentialActorId: input.credentialActorId,
      initiator: input.initiator,
      effect,
      vendorArgs,
      pinned,
      row,
      entry,
      access,
      app,
      advertisedTool: advertised[0],
    });

    if (approval && "replay" in approval) {
      return approval.replay as { text: string; isError: boolean };
    }

    let refused: "account" | "action" = "account";
    let reachedVendorAs: string | undefined;
    try {
      const { token, vendorUserId } = await connectionTokenFor(
        row,
        entry,
        input.credentialActorId ?? input.actorId,
        access,
        gatedMode,
      );
      if (
        pinned &&
        vendorUserId !== undefined &&
        !filedUnderPerson(pinned.vendorUserId, vendorUserId)
      ) {
        throw new PluginRefusedError(
          `That ${row.title} account isn't yours, so nothing was done.`,
          null,
        );
      }
      const runsAs =
        pinned && vendorUserId !== undefined
          ? pinned.vendorUserId
          : vendorUserId;
      const expectedFingerprint =
        !injectedVendor && access.transport === "mcp" && advertised[0]
          ? fingerprintTool({
              name: advertised[0].name,
              description: advertised[0].description,
              inputSchema: advertised[0].inputSchema as Record<string, unknown>,
              effect: advertised[0].effect ?? undefined,
              destructive: advertised[0].destructive,
              unclassified: advertised[0].unclassified,
              declaredRead: advertised[0].declaredRead,
            })
          : undefined;
      const vendor = injectedVendor ?? transportFor(access.transport).callTool;
      const callVendor = () =>
        vendor(
          {
            url: effectiveUrl(row, entry),
            token,
            tokenHeader: tokenHeaderFor(entry),
            actorId: runsAs ?? input.credentialActorId ?? input.actorId,
            ...(pinned?.accountId && runsAs !== undefined
              ? { accountId: pinned.accountId }
              : {}),
            botId: input.botId,
            threadId: input.threadId ?? currentApprovalContext()?.threadId,
            ...(expectedFingerprint ? { expectedFingerprint } : {}),
          },
          advertised[0]?.vendorName ?? toolName,
          vendorArgs,
        );
      const result =
        effect === "read"
          ? await withReadRetries(callVendor)
          : await callVendor();
      await recordAuditEvent(auditStore, {
        eventType: result.isError ? "mcp.call_failed" : "mcp.call_succeeded",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: result.isError
          ? {
              ...decided,
              failure:
                result.text.slice(0, 400) || "the tool reported an error",
            }
          : decided,
      });
      const answer = { text: result.text, isError: result.isError };
      await approval?.complete(answer);
      if (!result.accountGone && !result.actionNotAllowed) return answer;
      refused = result.accountGone ? "account" : "action";
      reachedVendorAs = runsAs;
    } catch (error) {
      if (error instanceof McpToolDriftError) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            refusal: "mcp_tool_drift",
            driftedTools: [...error.driftedTools],
          },
        });
        throw new PluginRefusedError(error.message, null);
      }
      await recordAuditEvent(auditStore, {
        eventType: "mcp.call_failed",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          ...decided,
          failure: (error instanceof Error
            ? withoutStatement(error)
            : String(error)
          ).slice(0, 400),
        },
      });
      throw error;
    }

    return handleDisconnectedCallAccount(this.ctx, this.accountsRepo, {
      row,
      access,
      refused,
      reachedVendorAs,
      gatedMode,
      pinned,
      opensAs,
      actorId: input.actorId,
      credentialActorId: input.credentialActorId,
    });
  }
}
