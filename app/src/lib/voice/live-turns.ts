import type { LiveVoiceEvent } from "./live";

/**
 * Where one live voice turn is, in the six awkward states every voice surface names:
 * `LISTENING` (the person is still speaking), `THINKING` (Pi is reasoning or running a tool),
 * `PARTIAL` (an answer is streaming), `IDLE` (the answer is complete), `INTERRUPTED` (the person
 * talked over it or a newer request replaced it) and `ERROR`.
 *
 * A chat turn only exists once Pi has a request, so it starts at `THINKING`: `LISTENING` (and the
 * voice model's own spoken replies) are drawn by the call widget, not the chat.
 */
export type LiveTurnPhase =
  | "LISTENING"
  | "THINKING"
  | "PARTIAL"
  | "IDLE"
  | "INTERRUPTED"
  | "ERROR";

/**
 * One Pi delegation of a running voice call, drawn into the chat while it happens.
 *
 * ONLY DELEGATIONS, NEVER SMALL TALK. The voice model's own back-and-forth ("Hey", "what's up")
 * stays in the call widget and the call summary: a turn exists only once Pi is handed a request
 * (`delegation_start`). Its answer is Pi's alone (`brain_delta`, `commentary`): the voice model's
 * `transcript.assistant` is a spoken paraphrase of those same words and is never mixed in.
 *
 * Temporary by design: it lives only as long as the call, and is hidden as soon as the same answer
 * is in the thread (see `visibleLiveTurns`). The voice archive takes over once the call ends.
 */
export type LiveVoiceTurn = {
  id: string;
  /** The spoken request Pi was handed, as the live transcript heard it. */
  userText: string;
  phase: LiveTurnPhase;
  /** The pill under the turn while work is under way: "Thinking…", "Using web search…". */
  activity?: string;
  /** Pi's answer so far, which is what the thread keeps. */
  text: string;
  delegationId: string;
  /**
   * The transcript entry the request was taken from, once known. Set when the request's words
   * arrive after the delegation started (transcription lags the tool call), so later refinements
   * of the same entry keep the bubble current.
   */
  userSeq?: number;
  /** Tools started and not yet finished, oldest first. */
  activeTools: readonly string[];
  /** Tools this turn has finished, oldest first, drawn as small chips under the answer. */
  doneTools: readonly LiveDoneTool[];
  /** Visible text ended (a tool or reasoning came next), so the next chunk starts a new span. */
  spanClosed: boolean;
};

/**
 * A finished tool, by its plain name ("web search"); `failed` when it came back with an error.
 * `seq` counts up within the turn, so each chip keeps one key while older ones drop off the front.
 */
export type LiveDoneTool = { seq: number; name: string; failed?: boolean };

export const MAX_LIVE_TURNS = 20;
/** Enough chips to read as a summary of the work; older ones fall off the front. */
export const MAX_DONE_TOOLS = 6;
const MAX_TURN_TEXT = 16_000;
export const THINKING_LABEL = "Thinking…";

const SETTLED: ReadonlySet<LiveTurnPhase> = new Set([
  "IDLE",
  "INTERRUPTED",
  "ERROR",
]);

/** `web_search` → "web search": a tool's name in plain words, without its server prefix. */
export function toolDisplayName(toolName: string): string {
  return toolName
    .replace(/^[a-z0-9]+[:.]/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** `web_search` → "Using web search…", the same wording the voice model is given. */
export function toolActivityLabel(toolName: string): string {
  const normalized = toolDisplayName(toolName);
  return normalized ? `Using ${normalized}…` : "Working…";
}

function capped(text: string): string {
  return text.length > MAX_TURN_TEXT ? text.slice(-MAX_TURN_TEXT) : text;
}

function replaceAt(
  turns: readonly LiveVoiceTurn[],
  index: number,
  patch: Partial<LiveVoiceTurn>,
): LiveVoiceTurn[] {
  const next = [...turns];
  const current = next[index];
  if (current) next[index] = { ...current, ...patch };
  return next;
}

/**
 * Folds one live voice event into the call's turns. Pure, and returns the SAME array when the
 * event changes nothing, so callers can skip a re-render.
 *
 * Only Pi's delegation events make or move a turn. Transcript chunks are read for one thing: the
 * words of a request Pi is already working on, when they arrive after the delegation started.
 * Events for a delegation no turn owns are stale (superseded or from before this call) and are
 * dropped rather than guessed at.
 */
export function applyLiveTurnEvent(
  turns: readonly LiveVoiceTurn[],
  event: LiveVoiceEvent,
): readonly LiveVoiceTurn[] {
  const lastIndex = turns.length - 1;
  const last = turns[lastIndex];

  switch (event.kind) {
    case "transcript": {
      // The voice model's words are a paraphrase of Pi's (or small talk): never in the chat.
      if (event.entry.role !== "user") return turns;
      const { seq, text } = event.entry;
      const owned = turns.findIndex((turn) => turn.userSeq === seq);
      if (owned !== -1) {
        return turns[owned]?.userText === text || !text.trim()
          ? turns
          : replaceAt(turns, owned, { userText: capped(text) });
      }
      // The request's words landing after Pi already took it over. Anything else said on the
      // call is small talk and stays in the widget.
      if (
        last &&
        !SETTLED.has(last.phase) &&
        last.userSeq === undefined &&
        !last.userText.trim() &&
        text.trim()
      ) {
        return replaceAt(turns, lastIndex, {
          userSeq: seq,
          userText: capped(text),
        });
      }
      return turns;
    }

    case "delegation_start": {
      const working = {
        delegationId: event.delegationId,
        phase: "THINKING",
        activity: THINKING_LABEL,
        text: "",
        activeTools: [],
        doneTools: [],
        spanClosed: false,
      } satisfies Partial<LiveVoiceTurn>;
      const asked = event.userText.trim() ? capped(event.userText) : "";
      // A newer delegation replaces one still running, in place.
      if (last && !SETTLED.has(last.phase)) {
        return replaceAt(
          turns,
          lastIndex,
          asked ? { ...working, userText: asked, userSeq: undefined } : working,
        );
      }
      const turn: LiveVoiceTurn = {
        id: `voice-turn-d${event.delegationId}`,
        ...working,
        // The voice model re-asking for words already on screen does not repeat the bubble.
        userText: last?.userText === asked ? "" : asked,
      };
      return [...turns, turn].slice(-MAX_LIVE_TURNS);
    }

    // Changes no turn: the persisted answer arrives through the thread, where
    // `visibleLiveTurns` hides this turn once the same words are stored.
    case "thread_persisted":
      return turns;

    // Call-level states (including the person talking over the voice model) belong to the
    // widget; a delegation only settles through its own events.
    case "state":
      return turns;

    default:
      break;
  }

  const index = turns.findIndex(
    (turn) => turn.delegationId === event.delegationId,
  );
  const turn = turns[index];
  if (!turn || SETTLED.has(turn.phase)) return turns;

  switch (event.kind) {
    case "thinking":
      return replaceAt(turns, index, {
        activeTools: [],
        activity: THINKING_LABEL,
        phase: turn.text ? turn.phase : "THINKING",
        spanClosed: turn.text.length > 0,
      });
    case "brain_delta":
      return replaceAt(turns, index, {
        phase: "PARTIAL",
        activity: undefined,
        activeTools: [],
        spanClosed: false,
        text: capped(turn.spanClosed ? event.delta : turn.text + event.delta),
      });
    case "tool":
      return replaceAt(turns, index, {
        phase: "THINKING",
        activity: toolActivityLabel(event.toolName),
        activeTools: [...turn.activeTools, event.toolName],
        spanClosed: turn.text.length > 0,
      });
    case "tool_end": {
      const targetName = toolDisplayName(event.toolName);
      const name = targetName || "tool";
      const seq = (turn.doneTools.at(-1)?.seq ?? 0) + 1;
      let activeTools = turn.activeTools;
      if (activeTools.length > 0) {
        const matchIndex = activeTools.findIndex(
          (tool) => toolDisplayName(tool) === targetName,
        );
        const removeIndex = matchIndex !== -1 ? matchIndex : 0;
        activeTools = [
          ...activeTools.slice(0, removeIndex),
          ...activeTools.slice(removeIndex + 1),
        ];
      }
      const nextTool = activeTools.at(-1);
      return replaceAt(turns, index, {
        activeTools,
        doneTools: [
          ...turn.doneTools,
          event.error ? { seq, name, failed: true } : { seq, name },
        ].slice(-MAX_DONE_TOOLS),
        activity: nextTool ? toolActivityLabel(nextTool) : THINKING_LABEL,
      });
    }
    case "commentary":
      if (!event.final) return turns;
      return replaceAt(turns, index, {
        phase: "IDLE",
        activity: undefined,
        activeTools: [],
        text: capped(event.text),
      });
    case "delegation_done":
      return replaceAt(turns, index, {
        phase: event.status === "error" ? "ERROR" : "IDLE",
        activity: undefined,
        activeTools: [],
      });
    default:
      return turns;
  }
}

/**
 * The live turns still worth drawing beside the thread.
 *
 * A finished Pi answer the thread already holds is dropped, so a turn never shows twice once the
 * persisted message arrives. Matched on the words, because the live turn never learns the id the
 * server gives the stored message.
 */
export function visibleLiveTurns(
  turns: readonly LiveVoiceTurn[],
  persisted: readonly { role: string; content?: unknown }[],
): readonly LiveVoiceTurn[] {
  const stored = new Set<string>();
  for (const message of persisted) {
    if (message.role === "assistant" && typeof message.content === "string") {
      const words = message.content.trim();
      if (words) stored.add(words);
    }
  }
  const shown = turns.filter(
    (turn) =>
      (turn.userText.trim() || turn.text.trim() || !SETTLED.has(turn.phase)) &&
      !(turn.phase === "IDLE" && stored.has(turn.text.trim())),
  );
  return shown.length === turns.length ? turns : shown;
}
