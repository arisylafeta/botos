import { approvalPhrase } from "@openbot/shared/tool-name";
import type { TaskStatus } from "../contracts";

/** Work queue kind for a task's turn. */
export const PROACTIVE_TASK_KIND = "proactive.task";
/** Attempt cap for a task's turn (initial run plus one retry). */
export const TASK_RUNS = 2;
/** Activity source suffix for a task's terminal failure line. */
export const FAILED_LINE = ":failed";
/** Activity source suffix for the person's ask recorded when a task starts. */
export const ASK_LINE = ":input";

const CUT_OFF = "the run was cut off partway through";
export const NEVER_STARTED = "it never started";

const REPLY_TAIL_MAX = 240;
const SHORT_SENTENCE = 20;
const QUOTE_MAX = 120;

const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const DRAFT =
  /^\s*(?:>|```|["“'‘]|\*{0,2}_{0,2}(?:draft|subject|to|dear|hi|hello)\b[^\n]{0,40}?:)/i;
const FOOTNOTE = /^(?:sources?|references?|citations?)\s*[:：\-–]/i;
const TRAILING = /(?:[\s"”'’)\]}»\p{Extended_Pictographic}]|️|‍)+$/u;

const asksIn = (sentence: string) =>
  sentence.replace(TRAILING, "").endsWith("?");

const plain = (line: string) =>
  line
    .replace(/^\s*(?:[-*+>•]|#{1,6}|\d+[.)])\s+/, "")
    .replace(/[*_`]+/g, "")
    .trim();

/** Priority-ordered task status derived from live queue/approval/resolution state. */
export function taskStatus(state: {
  resolved: boolean;
  needsInput: boolean;
  working: boolean;
  failed?: boolean;
}): TaskStatus {
  if (state.needsInput) return "needs_input";
  if (state.working) return "working";
  if (state.resolved) return "resolved";
  if (state.failed) return "failed";
  return "ready_for_review";
}

/** Plain user-facing failure reason suitable after "Couldn't finish:" and "I couldn't finish this:". */
export function plainFailure(error: string | null | undefined): string {
  if (!error) return CUT_OFF;
  if (error === NEVER_STARTED) return NEVER_STARTED;
  const stopped = /stopped after (\d+)s/.exec(error);
  if (stopped) {
    const minutes = Math.max(1, Math.round(Number(stopped[1]) / 60));
    return `the run took longer than ${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const rules: [RegExp, string][] = [
    [/finished without saying anything/i, "the run ended without a reply"],
    [/stopped to ask a question/i, "the run stopped to ask a question"],
    [/no longer available/i, "this conversation is gone"],
    [/nothing to start/i, "there was nothing to start"],
    [/before (it|retries) could/i, "it failed before it could be tried again"],
    [/\bpaused\b/i, "work is paused"],
    [/allowed model/i, "the model isn't allowed here"],
    [/lock/i, "the conversation was busy with another reply"],
    [/cancel|abort/i, "the run was stopped"],
    [
      /\b40[13]\b|authentication|api.?key|turned down the request|is limiting how many requests|doesn't offer the model/i,
      "the model provider turned the request away",
    ],
    [
      /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|socket hang up|unavailable|overloaded|\b50[234]\b|is having problems right now/i,
      "a service didn't answer",
    ],
  ];
  return (
    rules.find(([pattern]) => pattern.test(error))?.[1] ??
    "something went wrong during the run"
  );
}

/** Extracts the closing next-step sentence from a Bot reply and whether it asks the person something. */
export function replyEnding(reply: string | null | undefined): {
  tail: string | null;
  asks: boolean;
} {
  const paragraphs = (reply ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => /[\p{L}\p{N}]/u.test(paragraph));
  const footnote = (line: string) => FOOTNOTE.test(plain(line));
  const spoken = paragraphs.filter((paragraph) => {
    const lines = paragraph.split("\n").filter((line) => line.trim());
    return !(
      lines.every((line) => LIST_ITEM.test(line)) ||
      DRAFT.test(paragraph) ||
      (lines[0] !== undefined && footnote(lines[0]))
    );
  });
  const kept = spoken.length ? spoken : paragraphs.slice(-1);
  const sentencesOf = (paragraph: string | undefined) =>
    (paragraph ?? "")
      .split("\n")
      .filter((line) => !footnote(line))
      .map(plain)
      .flatMap((line) => line.split(/(?<=[.!?][\s"”'’)\]]*)\s+(?=\S)/))
      .map((sentence) => sentence.trim())
      .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
  const sentences = sentencesOf(kept.at(-1));
  const question = sentences.findLastIndex(asksIn);
  const at = question >= 0 ? question : sentences.length - 1;
  const chosen = sentences[at];
  if (!chosen) return { tail: null, asks: false };
  const before = sentences[at - 1] ?? sentencesOf(kept.at(-2)).at(-1);
  const sentence =
    chosen.length < SHORT_SENTENCE && before ? `${before} ${chosen}` : chosen;
  return {
    tail:
      sentence.length > REPLY_TAIL_MAX
        ? `${Array.from(sentence)
            .slice(0, REPLY_TAIL_MAX - 1)
            .join("")}…`
        : sentence,
    asks: spoken.length > 0 && question >= 0,
  };
}

/** Closing next-step sentence of a Bot reply, or null. */
export function replyTail(reply: string | null | undefined): string | null {
  return replyEnding(reply).tail;
}

/** Next-step summary from the last conversation message (only Bot messages, never the person's). */
export function nextStepOf(
  said: string | null | undefined,
  byBot: boolean,
): string | null {
  const text = said?.trim();
  if (!text || !byBot) return null;
  return replyTail(text);
}

/** Next-step summary for a task waiting on an approval or question. */
export function waitingLine(
  waiting:
    | {
        kind: "approval";
        toolRef: string;
        scope: string;
        target?: unknown;
        handOff: boolean;
      }
    | { kind: "question"; question: string },
): string {
  if (waiting.kind === "question") {
    const words = Array.from(waiting.question.trim());
    return `Waiting for your answer: ${words.length > QUOTE_MAX ? `${words.slice(0, QUOTE_MAX - 1).join("")}…` : words.join("")}`;
  }
  return `${waiting.handOff ? "This needs you" : "Waiting for your approval"}: ${approvalPhrase(waiting)}`;
}
