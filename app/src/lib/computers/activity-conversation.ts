import type { Message } from "@openbot/shared/ag-ui-types";
import {
  DECLINED_BY_PERSON,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import type { DecisionToolName } from "@openbot/shared/decision-tools";
import {
  argumentsOf,
  awaitingFreshLook,
  browserDetails,
  detailsOf,
  finishedAtOf,
  readOutcome,
  textOf,
} from "./activity-format";
import {
  type ActivityDetails,
  allowedBy,
  type BrowserStepName,
  COMPUTER_ACTIVITY_KINDS,
  type ComputerActivity,
  type ConversationCall,
  isBrowserStep,
  NO_DECISIONS,
  type StepDecisions,
} from "./activity-types";
import type { ToolOutcome } from "./call";

/**
 * Remember a value in a cache that keeps its most recent entries only. Long enough for every
 * computer call of the conversations a person has open; short of holding a session's output for ever.
 */
const CACHED = 1000;

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHED) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
}

/**
 * Each answer parsed once, and each call's arguments too: a file save's carry the whole file.
 *
 * A conversation is read on every change, which while a reply streams is every word of it, and the
 * SDK hands over a fresh copy of every message each time (`structuredClone` in `@ag-ui/client`), so
 * nothing can be remembered by the message object. Kept by id instead: the tool message's for an
 * answer, the call's for what it did. An id with new content (an answer the SDK fills in, arguments
 * still streaming) is read again.
 */
const answers = new Map<
  string,
  { content: unknown; outcome: ToolOutcome | null }
>();
const done = new Map<
  string,
  {
    args: string;
    answer: ToolOutcome;
    did: ActivityDetails;
    /** A browser step's arguments, read, and the label its snapshot gives its ref. */
    browser?: { args: Record<string, unknown>; label: string | undefined };
  }
>();

function answerOf(message: {
  id: string;
  content?: unknown;
}): ToolOutcome | null {
  const known = answers.get(message.id);
  if (known && known.content === message.content) return known.outcome;
  return remember(answers, message.id, {
    content: message.content,
    outcome: readOutcome(message.content),
  }).outcome;
}

function didOf(
  kind: ComputerActivity["kind"],
  call: { id: string; function: { arguments: string } },
  answer: ToolOutcome,
): ActivityDetails {
  const known = done.get(call.id);
  if (
    known &&
    known.answer === answer &&
    known.args === call.function.arguments
  )
    return known.did;
  return remember(done, call.id, {
    args: call.function.arguments,
    answer,
    did: detailsOf(kind, argumentsOf(call.function.arguments), answer),
  }).did;
}

/**
 * The label each snapshot gave each ref, by the snapshot's id: `{ snapshotId, elements: [{ ref,
 * name }] }` is what `computer_snapshot` answers (`SnapshotResult` in `server/src/computer/schema.ts`).
 */
type SnapshotLabels = Map<number, Map<string, string>>;

/** Each snapshot's labels, read once per answer: the conversation is read on every change. */
const labelled = new WeakMap<
  ToolOutcome,
  { snapshotId: number; labels: Map<string, string> } | null
>();

function snapshotLabelsOf(
  answer: ToolOutcome,
): { snapshotId: number; labels: Map<string, string> } | null {
  const known = labelled.get(answer);
  if (known !== undefined) return known;
  let read: { snapshotId: number; labels: Map<string, string> } | null = null;
  if (typeof answer.snapshotId === "number" && Array.isArray(answer.elements)) {
    const labels = new Map<string, string>();
    for (const element of answer.elements) {
      if (!element || typeof element !== "object") continue;
      const { ref, name } = element as { ref?: unknown; name?: unknown };
      const label = textOf(name);
      if (typeof ref === "string" && label) labels.set(ref, label);
    }
    read = { snapshotId: answer.snapshotId, labels };
  }
  labelled.set(answer, read);
  return read;
}

/** What the snapshot a step's ref came from calls that element. */
function labelFrom(
  labels: SnapshotLabels,
  args: Record<string, unknown>,
): string | undefined {
  if (typeof args.ref !== "string" || typeof args.snapshotId !== "number")
    return undefined;
  return labels.get(args.snapshotId)?.get(args.ref);
}

function browserDidOf(
  step: BrowserStepName,
  call: { id: string; function: { arguments: string } },
  answer: ToolOutcome,
  labels: SnapshotLabels,
): ActivityDetails {
  const known = done.get(call.id);
  const sameArgs = known?.args === call.function.arguments;
  const args =
    sameArgs && known?.browser
      ? known.browser.args
      : argumentsOf(call.function.arguments);
  const label = labelFrom(labels, args);
  if (
    known &&
    sameArgs &&
    known.answer === answer &&
    known.browser?.label === label
  )
    return known.did;
  return remember(done, call.id, {
    args: call.function.arguments,
    answer,
    browser: { args, label },
    did: browserDetails(step, args, answer, label),
  }).did;
}

/**
 * The approval card a Bot asks with before a step it would rather not take unasked (`askApproval`,
 * `components/gallery/decisions.tsx`).
 *
 * Asked before deleting a file, a person said no, and the Bot never called the command: the
 * conversation held the card and its answer and nothing else, so Activity never listed the step.
 * A card that names the command it asks about is that step. Declined, it is listed as one the person
 * declined, in the words a declined command uses. Allowed, it is not listed at all: the command the
 * Bot runs next is the step, and it is listed once, with what it printed.
 */
const ASK_APPROVAL = "askApproval" satisfies DecisionToolName;

const approvals = new Map<string, { args: string; command: string | null }>();

/** The command an approval card asks about, or null when it names none. Read once per call's arguments. */
function commandAskedAbout(call: {
  id: string;
  function: { arguments: string };
}): string | null {
  const known = approvals.get(call.id);
  if (known && known.args === call.function.arguments) return known.command;
  const command = argumentsOf(call.function.arguments).command;
  return remember(approvals, call.id, {
    args: call.function.arguments,
    command:
      typeof command === "string" && command.trim() ? command.trim() : null,
  }).command;
}

/** What the person answered on an approval card: its `{ decision }`, or null when it is not an answer. */
function decisionIn(content: unknown): "approved" | "declined" | null {
  if (typeof content !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(content);
    const decision =
      parsed && typeof parsed === "object"
        ? (parsed as { decision?: unknown }).decision
        : undefined;
    return decision === "approved" || decision === "declined" ? decision : null;
  } catch {
    return null;
  }
}

/** A step the person declined before the Bot took it, as the pane draws one. */
function declinedCommand(command: string): ActivityDetails {
  return {
    kind: "command",
    subject: command,
    output: outcomeForPerson(DECLINED_BY_PERSON),
    refused: true,
    declined: true,
  };
}

/**
 * The computer calls a conversation holds, in the order they were made, each with what it did, or
 * null while it waits for its answer. An approval card that names a command counts as one until the
 * person allows it (see `ASK_APPROVAL`).
 *
 * The answers are gathered first, from anywhere in the conversation: a stored thread can hold a
 * result ahead of its own call (see `repair-history.ts`). The last real answer to a call is the one
 * read, so the server's answer stored beside the browser's placeholder wins, as it does in the
 * transcript (`chat-messages.ts`).
 */
export function conversationActivity(
  messages: readonly Message[],
  decisions: StepDecisions = NO_DECISIONS,
): ConversationCall[] {
  const computerCalls = new Set<string>();
  const browserCalls = new Set<string>();
  const snapshots = new Set<string>();
  const askingAbout = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      if (COMPUTER_ACTIVITY_KINDS[call.function.name])
        computerCalls.add(call.id);
      else if (isBrowserStep(call.function.name)) {
        browserCalls.add(call.id);
        if (call.function.name === "computer_snapshot") snapshots.add(call.id);
      } else if (call.function.name === ASK_APPROVAL) {
        const command = commandAskedAbout(call);
        if (command) askingAbout.set(call.id, command);
      }
    }
  }
  // Only the computer's answers, and the person's on those cards: another tool's can be long, and nothing here reads it.
  const answered = new Map<string, ToolOutcome>();
  const decided = new Map<string, "approved" | "declined">();
  const labels: SnapshotLabels = new Map();
  for (const message of messages) {
    if (message.role !== "tool") continue;
    if (
      computerCalls.has(message.toolCallId) ||
      browserCalls.has(message.toolCallId)
    ) {
      const answer = answerOf(message);
      if (answer) answered.set(message.toolCallId, answer);
      const named =
        answer && snapshots.has(message.toolCallId)
          ? snapshotLabelsOf(answer)
          : null;
      if (named) labels.set(named.snapshotId, named.labels);
    } else if (askingAbout.has(message.toolCallId)) {
      const decision = decisionIn(message.content);
      if (decision) decided.set(message.toolCallId, decision);
    }
  }
  const calls: ConversationCall[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      const command = askingAbout.get(call.id);
      if (command !== undefined) {
        const decision = decided.get(call.id);
        if (decision === "approved") continue;
        calls.push({
          id: call.id,
          did: decision === "declined" ? declinedCommand(command) : null,
        });
        continue;
      }
      const name = call.function.name;
      const browser = isBrowserStep(name);
      const kind = COMPUTER_ACTIVITY_KINDS[name];
      if (!browser && !kind) continue;
      const answer = answered.get(call.id);
      if (browser && answer && awaitingFreshLook(answer)) continue;
      const did = !answer
        ? null
        : browser
          ? browserDidOf(name, call, answer, labels)
          : kind
            ? didOf(kind, call, answer)
            : null;
      const decision = decisions.get(call.id);
      const allowed = allowedBy(decision);
      const finishedAt = finishedAtOf(answer);
      calls.push({
        id: call.id,
        did: did && allowed ? { ...did, allowed } : did,
        ...(finishedAt === undefined ? {} : { finishedAt }),
        ...(decision?.at === undefined ? {} : { decidedAt: decision.at }),
      });
    }
  }
  return calls;
}
