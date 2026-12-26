import {
  HeadlessToolSuspension,
  type HeadlessWaiting,
} from "@openbot/toolkit/headless-tools";
import type {
  HeadlessAgentLike,
  HeadlessEventLike,
  HeadlessRunInput,
} from "./headless-context";

/**
 * Bridges an agent run into an async iterable of raw AG-UI events,
 * capturing `openbot.headless.waiting` suspensions and `onText` progress deltas.
 */
export function streamAgentEvents(input: {
  agent: HeadlessAgentLike;
  runInput: HeadlessRunInput;
  signal: AbortSignal;
  onWaiting: (suspension: HeadlessToolSuspension) => void;
  onText?: (text: string) => void;
  chunks: string[];
}): AsyncIterable<Record<string, unknown> & { type?: unknown }> {
  const { agent, runInput, signal, onWaiting, onText, chunks } = input;
  return {
    async *[Symbol.asyncIterator]() {
      const queue: Array<Record<string, unknown> & { type?: unknown }> = [];
      let done = false;
      let failure: unknown = null;
      let notify: (() => void) | null = null;
      let currentText = "";
      let unsubscribe: (() => void) | undefined;

      const wake = () => {
        const fn = notify;
        notify = null;
        fn?.();
      };

      const handleEvent = (raw: HeadlessEventLike) => {
        if (raw.type === "CUSTOM" && raw.name === "openbot.headless.waiting") {
          const value = raw.value as HeadlessWaiting & { message?: string };
          onWaiting(
            new HeadlessToolSuspension(
              value.message ?? "The turn is waiting for human input.",
              value,
            ),
          );
        }
        if (raw.type === "TEXT_MESSAGE_START") {
          currentText = "";
        } else if (raw.type === "TEXT_MESSAGE_CONTENT") {
          const delta = typeof raw.delta === "string" ? raw.delta : "";
          currentText += delta;
          if (onText && delta) {
            onText([...chunks, currentText].join("\n\n"));
          }
        } else if (raw.type === "TEXT_MESSAGE_END") {
          if (currentText.length > 0) chunks.push(currentText);
          currentText = "";
        }
        queue.push(raw);
        wake();
      };

      const onAbort = () => {
        try {
          agent.abortRun?.();
        } catch {}
        unsubscribe?.();
        done = true;
        wake();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      if (typeof agent.runAgent === "function") {
        void agent
          .runAgent(
            {
              runId: runInput.runId,
              tools: runInput.tools,
              context: runInput.context,
              forwardedProps: runInput.forwardedProps,
              ...(runInput.resume ? { resume: runInput.resume } : {}),
            },
            {
              onEvent: ({ event }) => {
                handleEvent(event);
              },
            },
          )
          .then(
            () => {
              done = true;
              wake();
            },
            (err) => {
              failure = err;
              done = true;
              wake();
            },
          );
      } else {
        const sub = agent.run(runInput).subscribe({
          next: (event) => handleEvent(event),
          error: (err) => {
            failure = err;
            done = true;
            wake();
          },
          complete: () => {
            done = true;
            wake();
          },
        });
        unsubscribe = () => sub.unsubscribe();
      }

      try {
        for (;;) {
          while (queue.length > 0) {
            const next = queue.shift();
            if (next) yield next;
          }
          if (failure !== null) throw failure;
          if (done) break;
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        unsubscribe?.();
      }
    },
  };
}
