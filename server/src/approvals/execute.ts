import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { RunAssertion } from "../agents/callback-token";
import type { AuditInitiator } from "../audit";
import { PluginRefusedError } from "../plugins/store";
import { isApprovalRecheck } from "./service";
import {
  type ApprovalAction,
  type ApprovalCandidate,
  ApprovalRefusedError,
  parseApprovalContinuation,
} from "./types";

type ToolRes = { text: string; isError: boolean };
export type ApprovedActionDependencies = {
  sourceFor(run: {
    actorId: string;
    botId: string;
    threadId: string;
    runId: string;
    depth: number;
    initiator: AuditInitiator;
  }): Promise<unknown>;
  gate(c: ApprovalCandidate): Promise<unknown>;
  computerTools(
    a: string,
    b: string,
    i: AuditInitiator,
  ): Promise<HeadlessTool[]>;
  hostTools(i: {
    actorId: string;
    botId: string;
    initiator: AuditInitiator;
  }): GrantedTool[];
  callTool(i: {
    ref: string;
    args: Record<string, unknown>;
    botId: string;
    actorId: string;
    initiator: AuditInitiator;
    credentialActorId?: string;
    threadId?: string;
  }): Promise<ToolRes>;
  credentialActorFor(a: string, b: string, ref: string): Promise<string>;
  coordinationCall(i: {
    name: string;
    args: Record<string, unknown>;
    run: RunAssertion;
  }): Promise<ToolRes | null>;
  readRun?(fwd: unknown): RunAssertion | null;
  answer(r: ToolRes): string;
  privateShareToolRef: string;
  refusalMarker: string;
  personInitiator: AuditInitiator;
};

export function createApprovedActionExecutor(d: ApprovedActionDependencies) {
  return async (a: ApprovalAction): Promise<unknown> => {
    const s = parseApprovalContinuation(a.continuation);
    const init = s.initiator ?? d.personInitiator;
    const base = {
      actorId: a.actorId,
      botId: a.botId,
      threadId: a.threadId,
      runId: a.runId,
      depth: 0,
      initiator: init,
    };
    if (!(await d.sourceFor(base)))
      throw new ApprovalRefusedError(
        "That conversation is no longer available to this Bot and person.",
      );
    if (a.toolRef === d.privateShareToolRef) {
      await d.gate({ ...a, continuation: s });
      return "The person allowed this share. Send it again now, unchanged.";
    }
    const comp = await d.computerTools(a.actorId, a.botId, init);
    if (s.toolName.startsWith("computer_")) {
      const t = comp.find((x) => x.definition.name === s.toolName);
      if (!t)
        throw new ApprovalRefusedError(
          "That computer tool is no longer available.",
        );
      return t.execute(s.args, {
        toolCallId: s.toolCallId,
        signal: new AbortController().signal,
      });
    }
    if (s.toolName.startsWith("host_")) {
      const t = d
        .hostTools({ actorId: a.actorId, botId: a.botId, initiator: init })
        .find((x) => x.name === s.toolName);
      if (!t)
        throw new ApprovalRefusedError(
          "That host tool is no longer available.",
        );
      const res = await t.execute(s.args);
      if (res.startsWith(d.refusalMarker)) throw new ApprovalRefusedError(res);
      return res;
    }
    const args = z.record(z.string(), z.unknown()).parse(s.args);
    if (a.toolRef.startsWith("bot/")) {
      const f = s.forwardedProps;
      const sig =
        f && typeof f === "object" && "openbotRun" in f
          ? (d.readRun?.(f.openbotRun) ?? null)
          : null;
      const run: RunAssertion =
        sig?.actorId === a.actorId && sig.botId === a.botId ? sig : base;
      const ans = await d.coordinationCall({ name: s.toolName, args, run });
      if (!ans)
        throw new ApprovalRefusedError(
          "That coordination tool is no longer available.",
        );
      if (ans.isError) throw new ApprovalRefusedError(ans.text);
      return ans.text;
    }
    try {
      const ca = isApprovalRecheck()
        ? a.actorId
        : await d.credentialActorFor(a.actorId, a.botId, a.toolRef);
      const res = await d.callTool({
        ref: a.toolRef,
        args,
        botId: a.botId,
        actorId: a.actorId,
        initiator: init,
        ...(ca === a.actorId ? {} : { credentialActorId: ca }),
        threadId: a.threadId,
      });
      if (res.isError) throw new Error(res.text);
      return d.answer(res);
    } catch (e) {
      if (e instanceof PluginRefusedError)
        throw new ApprovalRefusedError(e.message);
      throw e;
    }
  };
}
