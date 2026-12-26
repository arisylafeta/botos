import { AsyncLocalStorage } from "node:async_hooks";
import * as out from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type * as T from "./types";
import {
  ApprovalRefusedError,
  parseApprovalContinuation,
  withApprovalContext,
} from "./types";

type Res = { content: string; error?: string };

export type ApprovalResumeDependencies = {
  refusal?(a: T.ApprovalAction): Promise<string | null>;
  validate(a: T.ApprovalAction): Promise<T.ApprovalAction>;
  execute(a: T.ApprovalAction): Promise<unknown>;
  continue(i: {
    approvalId: string;
    messageId: string;
    continuation: T.ApprovalContinuation;
    result: Res;
  }): Promise<void>;
};

export const authAls = new AsyncLocalStorage<{
  id: string;
  digest: string;
  u: string;
}>();
export const probeAls = new AsyncLocalStorage<{ action?: T.ApprovalAction }>();
export const isApprovalRecheck = () => probeAls.getStore() !== undefined;

export class ApprovalValidated extends HeadlessToolSuspension {
  constructor() {
    super("The action was checked before execution.", {
      kind: "approval_validation",
    });
  }
}

const err = (m: string) => new ApprovalRefusedError(m);
const fail = (t: string): Res => ({ content: t, error: t });
const isPerm = (e: unknown) =>
  e instanceof Error &&
  (e.name === "ZodError" ||
    e.name === "CatalogueEntryUnknownError" ||
    (e instanceof HeadlessToolSuspension && !(e instanceof ApprovalValidated)));
const permMsg = (e: unknown) =>
  e instanceof HeadlessToolSuspension
    ? "it is waiting for another decision first."
    : e instanceof Error && e.name === "ZodError"
      ? "the saved request no longer has a valid shape."
      : "the app it needs is no longer available.";

export const strOut = (o: unknown) => {
  const s = typeof o === "string" ? o : JSON.stringify(o);
  if (s === undefined) throw err("The approved action returned no result.");
  return s;
};

export async function validateReentry(
  a: T.ApprovalAction,
  exec: () => Promise<unknown>,
) {
  const probe: { action?: T.ApprovalAction } = {};
  try {
    await withApprovalContext(parseApprovalContinuation(a.continuation), () =>
      probeAls.run(probe, exec),
    );
  } catch (e) {
    if (!(e instanceof ApprovalValidated)) throw e;
  }
  if (!probe.action)
    throw err("That action is no longer available for approval.");
  return probe.action;
}

export async function resumeApproval(
  store: T.ApprovalStore,
  u: string,
  id: string,
  deps: ApprovalResumeDependencies,
) {
  const req = await store.get(u, id);
  if (req.status === "completed") return;
  if (req.status === "pending")
    throw err("This action is still waiting for your decision.");
  const cont = req.action.continuation;
  if (!cont) throw err("The interrupted conversation is unavailable.");
  let res = req.result;
  const ref = !res && deps.refusal ? await deps.refusal(req.action) : null;
  if (ref) {
    if (await store.saveResult(u, id, fail(ref))) await store.finish(u, id);
    return;
  }
  if (!res) {
    if (req.status === "consumed") res = fail(out.OUTCOME_UNKNOWN);
    else if (req.status === "denied") res = fail(out.DECLINED_BY_PERSON);
    else if (req.decision === "handled")
      res = { content: out.HANDLED_BY_PERSON };
    else {
      let cur: T.ApprovalAction | undefined;
      try {
        cur = await deps.validate(req.action);
        if (cur.actorId !== u || cur.actionDigest !== req.action.actionDigest)
          throw err("The approved action or resolved target has changed.");
        if (!(await store.consume(u, id, cur.actionDigest))) {
          if ((await store.get(u, id)).status !== "approved") return;
          throw err("The rule that allowed this was removed before it ran.");
        }
      } catch (e) {
        if (!(e instanceof ApprovalRefusedError) && !isPerm(e)) throw e;
        res = fail(
          out.notDoneOnRecheck(
            e instanceof ApprovalRefusedError ? e.message : permMsg(e),
          ),
        );
      }
      if (!res) {
        if (!cur) res = fail(out.NOT_DONE);
        else {
          const ok = cur;
          try {
            res = {
              content: strOut(
                await withApprovalContext(cont, () =>
                  authAls.run({ id, digest: ok.actionDigest, u }, () =>
                    deps.execute(ok),
                  ),
                ),
              ),
            };
          } catch (e) {
            res = fail(e instanceof Error ? e.message : String(e));
          }
        }
      }
    }
    if (!(await store.saveResult(u, id, res))) return;
  }
  await deps.continue({
    approvalId: id,
    messageId: `approval:${id}`,
    continuation: cont,
    result: res,
  });
  await store.finish(u, id);
}

export async function abandonApproval(
  store: T.ApprovalStore,
  u: string,
  id: string,
  reason: string,
  deps: Pick<ApprovalResumeDependencies, "continue">,
) {
  const req = await store.get(u, id);
  if (req.status === "completed" || req.status === "pending") return;
  const res = req.result ?? fail(out.notCarriedOut(reason));
  if (!req.result && !(await store.saveResult(u, id, res))) return;
  if (req.action.continuation)
    await deps.continue({
      approvalId: id,
      messageId: `approval:${id}`,
      continuation: req.action.continuation,
      result: res,
    });
  await store.finish(u, id);
}
