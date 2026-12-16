import { IconFilter } from "@tabler/icons-react";
import { useState } from "react";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { type AuditAnswer, askAuditTrail } from "@/lib/audit/ask";
import { AskComposer } from "./ask-composer";

/** The longest question the server takes. */
const QUESTION_LIMIT = 500;

/**
 * "Ask": a question about what Bots did, read by the deployment's own model as filters.
 *
 * It shows nothing by itself. `onAnswer` hands the answer to the page, which puts its filters on the
 * table as chips over the trail's own rows, with the reading and anything the trail can't answer
 * beside them ({@link AuditAnswerNote}).
 */
export function AskTheTrail({
  onAnswer,
}: {
  onAnswer: (answer: AuditAnswer & { question: string }) => void;
}) {
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const question = text.trim();

  const ask = async () => {
    if (!question || asking) return;
    setProblem(null);
    setAsking(true);
    try {
      onAnswer({ ...(await askAuditTrail(question)), question });
    } catch (thrown) {
      setProblem((thrown as Error).message);
    } finally {
      setAsking(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-2"
      data-asking={asking ? "true" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void ask();
      }}
    >
      <AskComposer
        busy={asking}
        className="max-w-3xl"
        label="Ask about the audit trail"
        maxLength={QUESTION_LIMIT}
        onChange={setText}
        placeholder="Ask what Bots did, like “Gmail changes by a routine last week”"
        primary
        value={text}
      />
      {problem ? (
        <div className="max-w-3xl" data-audit-ask-problem>
          <InlineNotice>{problem}</InlineNotice>
        </div>
      ) : null}
    </form>
  );
}

/**
 * Under the question: what the filters show, read back by a call that never saw the question, and
 * what the trail can't answer, said plainly.
 *
 * The reading describes the filters as answered. Once the admin changes a chip it no longer
 * describes the table, and says so rather than standing as though it did.
 */
export function AuditAnswerNote({
  answer,
  edited,
}: {
  answer: AuditAnswer & { question: string };
  /** Whether the chips have changed since the answer arrived. */
  edited: boolean;
}) {
  return (
    <div className="flex max-w-3xl flex-col gap-2 text-sm">
      {answer.answerable === "no" ? (
        <div data-audit-unanswered>
          <InlineNotice tone="warning">
            The trail can't answer this. {answer.unanswered}
          </InlineNotice>
        </div>
      ) : (
        <>
          {answer.reading ? (
            <p
              className={
                // Stale once the chips change: said in the quiet colour, never by fading the text.
                edited
                  ? "flex gap-2 px-3.5 text-muted-foreground"
                  : "flex gap-2 px-3.5"
              }
              data-audit-reading
            >
              <IconFilter className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span>
                <span className="font-medium">What the filters show: </span>
                <span className="text-muted-foreground">{answer.reading}</span>
              </span>
            </p>
          ) : null}
          {answer.answerable === "partly" && answer.unanswered ? (
            <div data-audit-unanswered>
              <InlineNotice tone="warning">
                The rows answer part of this. {answer.unanswered}
              </InlineNotice>
            </div>
          ) : null}
          {edited ? (
            <p className="px-3.5 text-muted-foreground">
              You've changed the filters since. The reading above is for the
              filters as answered.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
