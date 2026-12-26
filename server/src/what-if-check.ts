import type { EnterpriseSnapshot } from "./admin/controls";
import type { ApprovalPolicyStore, ApprovalRule } from "./approvals/types";
import type { ActionPolicy, PolicyDecision } from "./computer/policy";
import type { PluginDecision } from "./plugins/plugin-store/model";

export type GovernanceReaders = {
  policy: () => ActionPolicy | null | undefined;
  enterprise: () => { snapshot: EnterpriseSnapshot | undefined } | null;
  grant: (ref: string, botId: string) => Promise<PluginDecision>;
  approvals?: {
    policy: ApprovalPolicyStore;
    rules: (ownerUserId: string) => Promise<ApprovalRule[]>;
  };
};

export function boundaryLayer(decision: PolicyDecision): { summary: string } {
  const verb = decision.allowed ? "allows" : "refuses";
  const subject = decision.ruleName
    ? `The rule "${decision.ruleName}"`
    : "A rule with no name";
  return { summary: `${subject} ${verb} it.` };
}
