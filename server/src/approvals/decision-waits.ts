import {
  DECISION_TOOLS,
  type DecisionToolName,
} from "@openbot/shared/decision-tools";

export const DECISION_KIND = "person.decision";
export const APPROVAL_CARDS: readonly string[] = Object.entries(DECISION_TOOLS)
  .filter(([, kind]) => kind === "approval")
  .map(([name]) => name);
export type DecisionPayload = {
  actorId: string;
  botId: string;
  threadId: string;
  channelId: string;
  runId: string;
  toolCallId: string;
  toolName: DecisionToolName;
  title: string | null;
};
