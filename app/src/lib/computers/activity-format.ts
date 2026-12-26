import {
  declinedByPerson,
  doneByPerson,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import type {
  ActivityDetails,
  BrowserStepName,
  ComputerActivity,
} from "./activity-types";
import type { ToolOutcome } from "./call";
import { fileSize, sentFileOf } from "./sent-file";

/** CopilotKit's stand-in for a frontend tool's answer that has not been given yet. */
const FORWARDED_TO_CLIENT = "Forwarded to client";

export function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * The computer turning a browser step away until the Bot looks at the page again, after a person
 * handed the browser back. An instruction to the Bot, not something it did: the transcript leaves it
 * out (`awaitingFreshLook` in `browser-activity.ts`), and so does the pane.
 */
export function awaitingFreshLook(answer: ToolOutcome): boolean {
  return (
    answer.ok === false &&
    answer.snapshotRequired === true &&
    answer.handoffStatus === undefined
  );
}

/** The name the computer resolved for the element a click or a field acted on, if it gave one. */
function elementName(result: ToolOutcome): string | undefined {
  const element = result.element;
  if (!element || typeof element !== "object") return undefined;
  const name = (element as { name?: unknown }).name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/** When the server finished a step it ran, from its answer (`finishedAt`), as a time. */
export function finishedAtOf(
  answer: ToolOutcome | undefined,
): number | undefined {
  if (typeof answer?.finishedAt !== "string") return undefined;
  const at = Date.parse(answer.finishedAt);
  return Number.isFinite(at) ? at : undefined;
}

export function argumentsOf(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * A computer call's result, as the transcript's line and the Activity pane both read it, or null
 * when it is not one yet.
 *
 * Three shapes reach a computer call's result. The computer's own answer, as JSON: from the
 * browser's handler, or the gate's `{ result }`, or the server's continuation after a decision, which
 * stores the same object. A placeholder while the answer is on its way: `{ waiting: true }`, which
 * the browser's handler returns when the gate holds the step for a person, and CopilotKit's own. And
 * a sentence instead of an answer: the server's, for a step the Bot did not carry out (declined,
 * refused when it was checked again, its outcome unknown, or done by the person themselves), or the
 * SDK's `Error: <message>` for a handler that threw. A sentence is drawn as not done, with the
 * sentence as its reason, because a step that did not run must never be drawn as one that ran and
 * printed nothing. The one exception is the person having done it: that was done, so it is read as
 * done, by them, and still with its sentence.
 *
 * One reader for both, because two drifted: the transcript read a sentence as an empty success, and
 * said "It printed nothing" about a command the person had just declined, beside a pane that said so.
 */
export function readOutcome(content: unknown): ToolOutcome | null {
  if (typeof content !== "string") return null;
  const text = content.trim();
  if (!text || text === FORWARDED_TO_CLIENT) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const outcome = parsed as Record<string, unknown>;
    if (outcome.waiting === true) return null;
    return { ...outcome, ok: outcome.ok !== false };
  }
  if (doneByPerson(text)) return { ok: true, doneByPerson: true, reason: text };
  if (declinedByPerson(text))
    return { ok: false, refused: true, declined: true, reason: text };
  return text.startsWith("Error:")
    ? { ok: false, reason: text.slice("Error:".length).trim() }
    : { ok: false, refused: true, reason: text };
}

/**
 * What a call printed, as text a person can read.
 *
 * One helper because the three surfaces this feeds all want the same thing and shape it differently:
 * a command has `stdout` and `stderr`, a file read has `text`, a listing has `entries`. A refusal
 * carries only its reason, and that is the most useful thing on the line.
 *
 * Never guesses. Something with none of those fields gives an empty string, and the pane says the
 * call printed nothing rather than inventing a summary.
 */
export function outputOf(result: ToolOutcome): string {
  if (
    result.refused === true ||
    result.ok === false ||
    result.doneByPerson === true
  ) {
    // The reason was written to the Bot ("Do not try this action ... again"); a person reads theirs.
    return typeof result.reason === "string"
      ? outcomeForPerson(result.reason)
      : "";
  }

  // `text`, which is what the read route answers with. Not `contents`: that is the name on the way
  // in, and reading it back gave an empty pane for a file the Bot had just read out loud.
  if (typeof result.text === "string") return result.text;

  if (Array.isArray(result.entries)) {
    return result.entries
      .map((entry) => {
        if (!entry || typeof entry !== "object") return String(entry);
        const { path, kind, bytes } = entry as Record<string, unknown>;
        const label = String(path ?? "");
        // A trailing slash for a folder, the way a terminal marks one, so a listing of a workspace
        // full of folders does not read as a list of extensionless files.
        if (kind === "folder") return `${label}/`;
        return typeof bytes === "number" ? `${label}  ${bytes} bytes` : label;
      })
      .join("\n");
  }

  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  // Both, in the order a terminal shows them, and labelled only when there is something on stderr:
  // most commands write nothing there and a permanent empty heading is noise.
  return stderr ? `${stdout}${stdout ? "\n" : ""}${stderr}` : stdout;
}

/**
 * What one answered browser step did, as the pane draws it.
 *
 * The subject is what it acted on: the page's address, the element's label, the key. NEVER WHAT WAS
 * TYPED. The computer declines to echo a field's value back for that reason, since a form is where a
 * password or a card number goes, and the arguments that carry it are not read here.
 *
 * THE LABEL, EVEN FOR A STEP THAT DID NOT RUN. The computer names the element in its answer, and a
 * step the person declined or did themselves has no such answer, only a sentence. It drew the ref
 * instead ("Declined f2e13", "Clicked on page e14"), a handle only the Bot can read. The snapshot the
 * Bot took the ref from names it too (`label`, see `snapshotLabelsOf`), so that name is used, and the
 * ref only when neither says.
 */
export function browserDetails(
  step: BrowserStepName,
  args: Record<string, unknown>,
  result: ToolOutcome,
  /** What the snapshot the ref came from calls the element, when the step's own answer does not. */
  label?: string,
): ActivityDetails {
  const notTheBot = {
    ...(result.refused === true ? { refused: true } : {}),
    ...(result.declined === true ? { declined: true } : {}),
    ...(result.doneByPerson === true ? { doneByPerson: true } : {}),
  };
  const failed =
    result.ok === false &&
    result.refused !== true &&
    result.doneByPerson !== true;
  const page = textOf(result.url);
  const subject =
    step === "computer_navigate"
      ? (page ?? textOf(args.url) ?? "")
      : step === "computer_click" || step === "computer_type"
        ? (elementName(result) ?? label ?? textOf(args.ref) ?? "")
        : step === "computer_key"
          ? (textOf(args.key) ?? "")
          : step === "computer_scroll"
            ? typeof args.deltaY === "number" && args.deltaY < 0
              ? "up"
              : "down"
            : (page ?? "");
  // A step that did not happen says why. One that did says nothing more, except the title of a page opened.
  const output =
    failed || result.refused === true || result.doneByPerson === true
      ? outputOf(result)
      : step === "computer_navigate"
        ? (textOf(result.title) ?? "")
        : "";
  return {
    kind: "browser",
    step,
    subject,
    output,
    ...(failed ? { failed: true } : {}),
    ...notTheBot,
  };
}

/** What one answered computer call did, as the pane draws it. */
export function detailsOf(
  kind: ComputerActivity["kind"],
  args: Record<string, unknown>,
  result: ToolOutcome,
): ActivityDetails {
  // Who did it, when the Bot did not: refused, or done by the person.
  const notTheBot = {
    ...(result.refused === true ? { refused: true } : {}),
    ...(result.declined === true ? { declined: true } : {}),
    ...(result.doneByPerson === true ? { doneByPerson: true } : {}),
  };
  const path = typeof args.path === "string" ? args.path : "";
  if (kind === "command")
    return {
      kind,
      subject: typeof args.command === "string" ? args.command : "",
      output: outputOf(result),
      ...(typeof result.exitCode === "number"
        ? { exitCode: result.exitCode }
        : {}),
      ...notTheBot,
      ...(result.truncated === true ? { truncated: true } : {}),
      ...(result.timedOut === true ? { timedOut: true } : {}),
    };
  if (kind === "write_file")
    return {
      kind,
      subject: path,
      /*
       * The path and the size, never the contents. A Bot may well be saving something it was told in
       * confidence, and the write route declines to echo it back for exactly that reason; putting it
       * in a pane would undo that. The arguments carry the contents, and they are not read here.
       */
      output:
        result.ok === false || result.doneByPerson === true
          ? outputOf(result)
          : typeof result.bytes === "number"
            ? `${result.bytes} bytes${args.append === true ? ", appended" : ""}`
            : "",
      // Not saved: the line must not say "Saved" about a file the computer never wrote.
      ...(result.ok === false &&
      result.refused !== true &&
      result.doneByPerson !== true
        ? { failed: true }
        : {}),
      ...notTheBot,
    };
  if (kind === "send_file") {
    const sent = sentFileOf(result);
    return {
      kind,
      subject: path,
      output: sent
        ? `${sent.name}, ${fileSize(sent.sizeBytes)}`
        : outputOf(result),
      // Not sent: the line must not say "Sent" about a file nobody received.
      ...(result.ok === false &&
      result.refused !== true &&
      result.doneByPerson !== true
        ? { failed: true }
        : {}),
      ...notTheBot,
    };
  }
  return {
    kind,
    subject: kind === "list_files" ? path || "the workspace" : path,
    output: outputOf(result),
    ...notTheBot,
  };
}
