/**
 * What a Bot has been doing on its computer: the pages it opened and acted on, the commands it ran,
 * and the files it read and saved.
 *
 * Thin backwards-compatible barrel over the focused activity modules (`activity-types`,
 * `activity-format`, `activity-conversation`, `activity-wipe`, `activity-store`).
 */

import { createActivityStore } from "./activity-store";

const defaultStore = createActivityStore();

export const {
  recordActivity,
  noteWatched,
  noteAnswered,
  activityFor,
  useConversationActivity,
  noteBrowsed,
  subscribeToActivity,
  clearActivity,
} = defaultStore;

export { conversationActivity } from "./activity-conversation";
export {
  browserDetails,
  detailsOf,
  outputOf,
  readOutcome,
} from "./activity-format";
export {
  type ActivityDetails,
  type AllowedDecision,
  type BrowserStepName,
  type ComputerActivity,
  type ConversationCall,
  decisionsIn,
  type StepDecision,
  type StepDecisions,
} from "./activity-types";
