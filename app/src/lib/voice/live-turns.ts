import type { LiveVoiceEvent } from "./live";

/**
 * Where one live voice turn is, in the six awkward states every voice surface names:
 * `LISTENING` (the person is still speaking), `THINKING` (Pi is reasoning or running a tool),
 * `PARTIAL` (an answer is streaming), `IDLE` (the answer is complete), `INTERRUPTED` (the person
 * talked over it or a newer request replaced it) and `ERROR`.
 */
export type LiveTurnPhase =
  | "LISTENING"
  | "THINKING"
  | "PARTIAL"
  | "IDLE"
  | "INTERRUPTED"
  | "ERROR";

/**
 * One exchange of a running voice call, drawn into the chat while it happens.
 *
 * Temporary by design: it lives only as long as the call, and is hidden as soon as the same answer
 * is in the thread (see `visibleLiveTurns`). The voice archive takes over once the call ends.
 */
export type LiveVoiceTurn = {
  id: string;
  /** What the person said, as the live transcript heard it so far. */
  userText: string;
  phase: LiveTurnPhase;
  /** The pill under the turn while work is under way: "Thinking…", "Using web search…". */
  activity?: string;
  /** The answer so far: Pi's streamed text, or the voice model's own words for a turn it handled alone. */
  text: string;
  /** `brain`: Pi's answer, which is what the thread keeps. `spoken`: the voice model answered alone. */
  source: "brain" | "spoken";
  delegationId?: string;
  userSeq?: number;
  /** Tools started and not yet finished. */
  openTools: number;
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

function append(
  turns: readonly LiveVoiceTurn[],
  turn: LiveVoiceTurn,
): LiveVoiceTurn[] {
  return [...turns, turn].slice(-MAX_LIVE_TURNS);
}

function freshTurn(
  id: string,
  patch: Partial<LiveVoiceTurn> = {},
): LiveVoiceTurn {
  return {
    id,
    userText: "",
    phase: "LISTENING",
    text: "",
    source: "spoken",
    openTools: 0,
    doneTools: [],
    spanClosed: false,
    ...patch,
  };
}

/**
 * Folds one live voice event into the call's turns. Pure, and returns the SAME array when the
 * event changes nothing, so callers can skip a re-render.
 *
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
      const { seq, role, text } = event.entry;
      if (role === "user") {
        const index = turns.findIndex((turn) => turn.userSeq === seq);
        if (index !== -1) {
          return turns[index]?.userText === text
            ? turns
            : replaceAt(turns, index, { userText: capped(text) });
        }
        if (!text.trim()) return turns;
        // The person spoke again: a voice-only answer they talked over is finished.
        const settledPrevious =
          last && !last.delegationId && last.phase === "PARTIAL"
            ? replaceAt(turns, lastIndex, { phase: "IDLE" })
            : turns;
        return append(
          settledPrevious,
          freshTurn(`voice-turn-${seq}`, { userSeq: seq, userText: text }),
        );
      }

      if (!text.trim()) return turns;
      // A delegated turn's answer is Pi's; what the voice model reads aloud is the same words.
      if (last?.delegationId) return turns;
      if (!last) {
        return append(
          turns,
          freshTurn(`voice-turn-a${seq}`, {
            phase: "PARTIAL",
            text: capped(text),
          }),
        );
      }
      // The transcript coalesces one spoken reply into one entry, so its latest text is the reply.
      return replaceAt(turns, lastIndex, {
        phase: "PARTIAL",
        source: "spoken",
        text: capped(text),
      });
    }

    case "delegation_start": {
      const working: Partial<LiveVoiceTurn> = {
        delegationId: event.delegationId,
        phase: "THINKING",
        activity: THINKING_LABEL,
        text: "",
        source: "brain",
        openTools: 0,
        doneTools: [],
        spanClosed: false,
      };
      // The request the person just made, not yet handed to Pi: Pi takes it over.
      if (last && !last.delegationId) {
        return replaceAt(turns, lastIndex, {
          ...working,
          userText: last.userText || event.userText,
        });
      }
      // A newer delegation for the same words replaces one still running, in place.
      if (last && !SETTLED.has(last.phase)) {
        return replaceAt(turns, lastIndex, working);
      }
      return append(
        turns,
        freshTurn(`voice-turn-d${event.delegationId}`, {
          ...working,
          // The voice model re-asking for words already on screen does not repeat the bubble.
          userText: last?.userText === event.userText ? "" : event.userText,
        }),
      );
    }

    // Changes no turn: the persisted answer arrives through the thread, where
    // `visibleLiveTurns` hides this turn once the same words are stored.
    case "thread_persisted":
      return turns;

    case "state": {
      if (event.state !== "INTERRUPTED") return turns;
      if (!last || last.delegationId || last.phase !== "PARTIAL") return turns;
      return replaceAt(turns, lastIndex, { phase: "INTERRUPTED" });
    }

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
        activity: turn.openTools > 0 ? turn.activity : THINKING_LABEL,
        phase: turn.text ? turn.phase : "THINKING",
        spanClosed: turn.text.length > 0,
      });
    case "brain_delta":
      return replaceAt(turns, index, {
        phase: "PARTIAL",
        activity: undefined,
        spanClosed: false,
        text: capped(turn.spanClosed ? event.delta : turn.text + event.delta),
      });
    case "tool":
      return replaceAt(turns, index, {
        phase: "THINKING",
        activity: toolActivityLabel(event.toolName),
        openTools: turn.openTools + 1,
        spanClosed: turn.text.length > 0,
      });
    case "tool_end": {
      const openTools = Math.max(0, turn.openTools - 1);
      const name = toolDisplayName(event.toolName) || "tool";
      const seq = (turn.doneTools.at(-1)?.seq ?? 0) + 1;
      return replaceAt(turns, index, {
        openTools,
        doneTools: [
          ...turn.doneTools,
          event.error ? { seq, name, failed: true } : { seq, name },
        ].slice(-MAX_DONE_TOOLS),
        ...(openTools === 0 ? { activity: THINKING_LABEL } : {}),
      });
    }
    case "commentary":
      if (!event.final) return turns;
      return replaceAt(turns, index, {
        phase: "IDLE",
        activity: undefined,
        openTools: 0,
        text: capped(event.text),
      });
    case "delegation_done":
      return replaceAt(turns, index, {
        phase: event.status === "error" ? "ERROR" : "IDLE",
        activity: undefined,
        openTools: 0,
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
      !(
        turn.source === "brain" &&
        turn.phase === "IDLE" &&
        stored.has(turn.text.trim())
      ),
  );
  return shown.length === turns.length ? turns : shown;
}
