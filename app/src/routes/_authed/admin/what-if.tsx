import {
  EMPTY_WHAT_IF_ACTION,
  missingFrom,
  type WhatIfAction,
} from "@openbot/shared/what-if";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { AskComposer } from "@/components/audit/ask-composer";
import {
  PageCard,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Loading, PrimaryButton, ShimmerBar } from "@/components/liquid";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { ActionChips } from "@/components/what-if/action-chips";
import { WhatIfResultView } from "@/components/what-if/what-if-result";
import {
  askWhatIf,
  checkWhatIf,
  type WhatIfChecked,
} from "@/lib/what-if/check";
import { whatIfVocabularyQueryOptions } from "@/lib/what-if/queries";

/**
 * `action` is an action to start from, as JSON: what "Try a change" on an Audit row's "Why did this
 * happen?" hands over, so the admin can change one thing and check again.
 */
export const Route = createFileRoute("/_authed/admin/what-if")({
  validateSearch: z.object({ action: z.string().optional() }),
  component: WhatIfPage,
});

/** The longest question the server takes. */
const QUESTION_LIMIT = 500;

/** An action handed over in the address, or none. Only the action's own fields are read. */
function actionFrom(raw: string | undefined): WhatIfAction | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const action = { ...EMPTY_WHAT_IF_ACTION };
    for (const key of Object.keys(action) as (keyof WhatIfAction)[])
      if (typeof parsed[key] === "string")
        (action as Record<string, string>)[key] = parsed[key] as string;
    return action;
  } catch {
    return null;
  }
}

/**
 * "What would happen if…": an admin asks what OpenBot would do with one action. The model only reads
 * the question as the action, shown as chips the admin can change; Check then asks every control in
 * the order OpenBot asks them, and says which one decides.
 *
 * Under What happened in Admin, beside Audit, whose rows answer the same question about the past.
 */
function WhatIfPage() {
  const search = Route.useSearch();
  const vocabulary = useQuery(whatIfVocabularyQueryOptions());
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState<string | null>(null);
  const [unclear, setUnclear] = useState<string | null>(null);
  /** The question the chips were read from, until the admin starts over. */
  const [asked, setAsked] = useState<string | null>(null);
  const [action, setActionState] = useState<WhatIfAction>(
    () => actionFrom(search.action) ?? EMPTY_WHAT_IF_ACTION,
  );
  const [checked, setChecked] = useState<WhatIfChecked | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkProblem, setCheckProblem] = useState<string | null>(null);
  const question = text.trim();

  const setAction = (next: WhatIfAction) => {
    setActionState(next);
    // The answer below is for the action as it was checked; a change makes it stale.
    setChecked(null);
    setCheckProblem(null);
  };

  const ask = async () => {
    if (!question || asking) return;
    setAskProblem(null);
    setUnclear(null);
    setAsking(true);
    try {
      const reading = await askWhatIf(question);
      if (reading.understood === "no") setUnclear(reading.unclear);
      else {
        setAsked(question);
        setAction(reading.action);
      }
    } catch (thrown) {
      setAskProblem((thrown as Error).message);
    } finally {
      setAsking(false);
    }
  };

  // Why Check can't run yet. Until the Bots and apps arrive it can't either, and bars say so.
  const missing = vocabulary.data
    ? missingFrom(action, vocabulary.data)
    : "Not loaded yet.";

  const check = async () => {
    if (missing || checking) return;
    setCheckProblem(null);
    setChecking(true);
    try {
      setChecked(await checkWhatIf(action, asked ?? undefined));
    } catch (thrown) {
      setCheckProblem((thrown as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <PageShell
      description="Ask what Supabots would do if a Bot took an action. Every control answers in the order Supabots checks them, and you see which one decides."
      descriptionAsTooltip
      title="What would happen"
    >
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
          label="Ask what would happen"
          maxLength={QUESTION_LIMIT}
          onChange={setText}
          placeholder="Could the Sales Bot send email from Gmail when a routine runs it?"
          value={text}
        />
        {askProblem ? (
          <div data-what-if-problem>
            <InlineNotice>{askProblem}</InlineNotice>
          </div>
        ) : unclear ? (
          <div data-what-if-unclear>
            <InlineNotice tone="warning">{unclear}</InlineNotice>
          </div>
        ) : null}
      </form>

      <PageSection
        description={asked ? "Fix anything it misread, then check." : undefined}
        info="This is how Supabots reads your question. Ask above, or set the action yourself, then check it."
        title="The action"
      >
        {vocabulary.isError ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => vocabulary.refetch()}
            retrying={vocabulary.isRefetching}
            title="Couldn't load this Supabots' Bots and apps"
          >
            Check that Supabots is running, then try again.
          </InlineNotice>
        ) : (
          <PageCard
            className="mt-3"
            footer={
              <>
                {/* Beside the button it explains: what is still missing before Check can run. */}
                {missing && vocabulary.data ? (
                  <p
                    className="mr-auto self-center text-muted-foreground text-sm"
                    data-what-if-missing
                  >
                    {missing}
                  </p>
                ) : null}
                <PrimaryButton
                  size="sm"
                  aria-busy={checking}
                  disabled={Boolean(missing) || checking}
                  onClick={() => void check()}
                  type="button"
                >
                  Check
                </PrimaryButton>
              </>
            }
          >
            {vocabulary.data ? (
              <ActionChips
                action={action}
                onChange={setAction}
                vocabulary={vocabulary.data}
              />
            ) : (
              // The chips' own shape: six 32px pills, wrapping as they will.
              <Loading
                className="flex flex-wrap gap-2"
                label="Loading this Supabots' Bots and apps"
              >
                {[104, 132, 196, 124, 108, 112].map((width) => (
                  <ShimmerBar h={32} key={width} round w={width} />
                ))}
              </Loading>
            )}
          </PageCard>
        )}
        {checkProblem ? (
          <InlineNotice className="mt-3">{checkProblem}</InlineNotice>
        ) : null}
      </PageSection>

      {checked ? (
        <PageSection
          description="Each control, in the order Supabots checks them."
          descriptionAsTooltip
          title="What happens"
        >
          <WhatIfResultView result={checked.result} />
        </PageSection>
      ) : null}
    </PageShell>
  );
}
