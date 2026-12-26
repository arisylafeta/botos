import type { ApprovalDecision, ApprovalInboxData } from "@/lib/approvals";

/**
 * Leaf types, tool-kind mappings, and approval-decision indexing for a Bot's computer activity.
 */

/**
 * The browser steps, which the pane lists as well.
 *
 * Every step the computer's browser takes for a Bot (`COMPUTER_TOOLS` in `server/src/computer/schema.ts`),
 * reading a page included: a run that only researches is all reading, and it is still what the Bot did.
 */
export const BROWSER_STEPS = [
  "computer_navigate",
  "computer_read",
  "computer_snapshot",
  "computer_screenshot",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
] as const;

export type BrowserStepName = (typeof BROWSER_STEPS)[number];

const BROWSER_STEP_SET: ReadonlySet<string> = new Set(BROWSER_STEPS);

export function isBrowserStep(name: string): name is BrowserStepName {
  return BROWSER_STEP_SET.has(name);
}

/** One thing a Bot did on its computer. */
export type ComputerActivity = {
  /** The tool call it was. A call read again is this same entry, never a second one. */
  id: string;
  /**
   * When it finished, for the timestamp beside it. From the step's own answer, which says when it
   * finished (`finishedAt`, see `withFinishedAt` in `shared/computer-control.ts`), whether the
   * browser ran it or the server did after an approval. Otherwise only for a call this page watched:
   * one the person answered here (when they answered), or one it started running. A step whose
   * answer is a sentence, or from before answers said when, opened later says what was done, not
   * when: the time the page read it would be a guess drawn as a fact.
   */
  at?: number;
  kind:
    | "command"
    | "read_file"
    | "write_file"
    | "list_files"
    | "send_file"
    | "browser";
  /**
   * For a browser step, which one it was (`computer_navigate`, `computer_click` and so on). The pane
   * names it as the transcript does (`ownToolLabel` in `shared/tool-name.ts`).
   */
  step?: BrowserStepName;
  /** The command, or the path. For a browser step, the page, the element or the key. What the line says it acted on. */
  subject: string;
  /** What came back. Empty when a command printed nothing, which is worth showing as itself. */
  output: string;
  /** Present for a command. Non-zero is drawn as a failure. */
  exitCode?: number;
  /**
   * A step the computer did not carry out: a page that would not load, an element that was gone, a
   * file that was not saved (its computer was held for a person, say).
   */
  failed?: boolean;
  /** A boundary refused it, or it was not carried out. Drawn differently from a command that ran and failed. */
  refused?: boolean;
  /** Refused because the person declined it, so the line says declined rather than what it would have done. */
  declined?: boolean;
  /** The person allowed it on its card, and how: the line says so, as it says a step was declined. */
  allowed?: AllowedDecision;
  /**
   * It was handed to the person and they did it themselves. Done, so not drawn as refused, and
   * nothing ran on the computer for it, so not drawn as a command that printed nothing either.
   */
  doneByPerson?: boolean;
  /** The far side cut the output short, or stopped the command. Said out loud rather than implied. */
  truncated?: boolean;
  timedOut?: boolean;
};

/** How a person allowed a step on its card. */
export type AllowedDecision = Extract<
  ApprovalDecision,
  "allow_once" | "allow_conversation" | "allow_always"
>;

/** What a call did, without the bookkeeping the pane adds to it. */
export type ActivityDetails = Omit<ComputerActivity, "id" | "at">;

/**
 * One computer call in a conversation: what it did, or null while it waits for its answer, and when
 * it finished when its answer says so.
 */
export type ConversationCall = {
  id: string;
  did: ActivityDetails | null;
  finishedAt?: number;
  /** When the person answered it on its card, for a step whose answer is a sentence that says no time. */
  decidedAt?: number;
};

/** What the person answered on a step's card, and when, by the step's call. */
export type StepDecision = { decision: ApprovalDecision; at?: number };
export type StepDecisions = ReadonlyMap<string, StepDecision>;

export const NO_DECISIONS: StepDecisions = new Map();

/** The calls that act on the computer behind the screen, and what the pane calls each. */
export const COMPUTER_ACTIVITY_KINDS: Record<string, ComputerActivity["kind"]> =
  {
    computer_run_command: "command",
    computer_read_file: "read_file",
    computer_write_file: "write_file",
    computer_list_files: "list_files",
    computer_send_file: "send_file",
  };

/**
 * The person's answers on the cards of this owner's recent steps, by call, from the approvals inbox
 * the conversation already reads. The card says what was answered while it shows; once answered it
 * folds away, and the step's own answer is the computer's, or a sentence for the Bot, neither of
 * which says how the person answered or, for a sentence, when. So "Allow for this conversation" left
 * no line in Activity, and a step declined there had no time once the conversation was opened again.
 */
export function decisionsIn(
  inbox: ApprovalInboxData | undefined,
): StepDecisions {
  const decisions = new Map<string, StepDecision>();
  for (const request of inbox?.requests ?? []) {
    const id = request.action.toolCallId;
    if (!id || !request.decision) continue;
    const at = request.decidedAt ? Date.parse(request.decidedAt) : Number.NaN;
    decisions.set(id, {
      decision: request.decision,
      ...(Number.isFinite(at) ? { at } : {}),
    });
  }
  return decisions;
}

export function allowedBy(
  decision: StepDecision | undefined,
): AllowedDecision | undefined {
  const answered = decision?.decision;
  return answered === "allow_once" ||
    answered === "allow_conversation" ||
    answered === "allow_always"
    ? answered
    : undefined;
}
