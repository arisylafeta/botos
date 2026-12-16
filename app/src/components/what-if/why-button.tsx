import { whatIfExplainable } from "@openbot/shared/what-if";
import { IconHelpCircle } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { AuditEvent } from "@/components/audit/audit-cells";
import { Loading, ShimmerBar } from "@/components/liquid";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { explainAuditEvent, type WhatIfExplained } from "@/lib/what-if/check";
import { OUTCOMES, WhatIfResultView } from "./what-if-result";

/** Whether "Why did this happen?" can answer for a row: one OpenBot's controls decided. */
export function explainable(event: AuditEvent): boolean {
  return whatIfExplainable(event);
}

const RECORDED_WORDS = {
  allowed: "Allowed",
  refused: "Refused",
  asks: "Asked first",
  hands_off: "Handed to the person",
  failed: "Allowed, then didn't finish",
} as const;

/**
 * "Why?" on an Audit row: the same check "What would happen" runs, asked about the row's own recorded
 * facts, with no model. The dialog says what the row recorded, then what every control says about it
 * today, and where the two differ because a setting has changed since.
 */
export function WhyButton({ event }: { event: AuditEvent }) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<WhatIfExplained | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const show = async () => {
    setOpen(true);
    if (answer || loading) return;
    setProblem(null);
    setLoading(true);
    try {
      setAnswer(await explainAuditEvent(event.id));
    } catch (thrown) {
      setProblem((thrown as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const differs =
    answer &&
    answer.recorded.outcome !== "failed" &&
    (answer.recorded.outcome !== answer.result.outcome ||
      (answer.recorded.layer !== null &&
        answer.recorded.layer !== answer.result.decidedBy));

  return (
    <>
      <Button
        className="-ms-2 mt-1 text-muted-foreground"
        data-why={event.id}
        onClick={() => void show()}
        size="xs"
        variant="ghost"
      >
        <IconHelpCircle />
        Why?
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Why did this happen?</DialogTitle>
            <DialogDescription>
              Each of OpenBot's controls, asked about this event's own facts
              with today's settings.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 overflow-y-auto">
            {loading ? (
              // The shape of the answer: what was recorded, the headline, then a card per control.
              <Loading
                className="flex flex-col gap-4"
                label="Loading the answer"
              >
                <ShimmerBar h={12} w="70%" />
                <div className="flex flex-row items-center gap-3">
                  <ShimmerBar h={36} round w={36} />
                  <div className="flex flex-1 flex-col gap-2">
                    <ShimmerBar h={12} w={96} />
                    <ShimmerBar h={10} w="80%" />
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  {[0, 1, 2].map((row) => (
                    <div
                      className={cn(
                        surface.inset,
                        "flex flex-row items-center gap-3 p-3",
                      )}
                      key={row}
                    >
                      <ShimmerBar h={32} radius={8} w={32} />
                      <div className="flex flex-1 flex-col gap-2">
                        <ShimmerBar h={10} w={120} />
                        <ShimmerBar h={10} w="60%" />
                      </div>
                    </div>
                  ))}
                </div>
              </Loading>
            ) : problem ? (
              <InlineNotice>{problem}</InlineNotice>
            ) : answer ? (
              <div className="flex flex-col gap-4">
                <div
                  className="flex items-start gap-2 text-sm"
                  data-why-recorded={answer.recorded.outcome}
                >
                  <StatusPill
                    tone={
                      answer.recorded.outcome === "failed"
                        ? "neutral"
                        : OUTCOMES[answer.recorded.outcome].pill
                    }
                  >
                    {RECORDED_WORDS[answer.recorded.outcome]}
                  </StatusPill>
                  <span>
                    <span className="font-medium">Then: </span>
                    <span className="text-muted-foreground">
                      {answer.recorded.summary}
                    </span>
                  </span>
                </div>
                {differs ? (
                  <InlineNotice tone="warning">
                    Today's settings decide this differently. Something has
                    changed since it happened.
                  </InlineNotice>
                ) : null}
                <WhatIfResultView inDialog result={answer.result} />
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            {answer ? (
              <Button
                render={(props) => (
                  <Link
                    {...props}
                    search={{ action: JSON.stringify(answer.action) }}
                    to="/admin/what-if"
                  />
                )}
                size="sm"
                variant="outline"
              >
                Try a change
              </Button>
            ) : null}
            <Button
              onClick={() => setOpen(false)}
              size="sm"
              variant="secondary"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
