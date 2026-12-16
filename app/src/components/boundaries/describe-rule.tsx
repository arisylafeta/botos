import { IconSparkles } from "@tabler/icons-react";
import type * as React from "react";
import { useState } from "react";
import { InsetNotice } from "@/components/boundaries/inset";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { isComposing } from "@/lib/composing";
import {
  type PolicyTranslation,
  translatePolicyRule,
} from "@/lib/computers/policy-translate";
import { cn } from "@/lib/utils";

/** What came back for one description, kept beside the words it came from. */
export type WrittenRule = PolicyTranslation & { text: string };

/**
 * A text box with its own button inside it, as the chat composer has: the words, then the one thing
 * to do with them at the box's lower right. The frame takes the field's look and its focus ring, and
 * the textarea inside it draws none of its own.
 */
export function ComposerField({
  action,
  children,
  hint,
}: {
  /** The button that acts on the words. */
  action: React.ReactNode;
  /** The textarea, drawn with {@link COMPOSER_TEXTAREA}. */
  children: React.ReactNode;
  /** A quiet line beside the button: "Enter to write". Hidden on a phone, which has no Enter to mean it. */
  hint?: React.ReactNode;
}) {
  return (
    <div className="liquid-field flex flex-col" data-slot="composer-field">
      {children}
      <div className="flex flex-row items-center justify-between gap-2 px-2 pb-2">
        <span className="min-w-0 truncate pl-1 text-muted-foreground text-xs max-sm:invisible">
          {hint}
        </span>
        {action}
      </div>
    </div>
  );
}

/** A textarea inside {@link ComposerField}: the frame around it is the field. */
export const COMPOSER_TEXTAREA =
  "resize-none border-0 bg-transparent px-3 pt-2.5 pb-1 hover:bg-transparent focus-visible:border-0 focus-visible:bg-transparent focus-visible:shadow-none";

/**
 * A sentence in, and a button that hands it to the deployment's model: the field a boundary and a
 * team approval rule are both described in.
 *
 * `write` does the asking and answers with a sentence to show under the field when the answer can't
 * be used, or null when it was handed on. A failure it throws is shown the same way, in its message.
 * Enter writes; it never reaches a form around the field, whose Enter saves.
 */
export function DescribeField({
  id,
  label,
  description,
  placeholder,
  action,
  write,
}: {
  id: string;
  label: string;
  description: string;
  placeholder: string;
  /** The button: "Write rule". It reads "Writing…" while the model answers. */
  action: string;
  write: (text: string) => Promise<string | null>;
}) {
  const [text, setText] = useState("");
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const described = text.trim();

  const ask = async () => {
    if (!described || writing) return;
    setProblem(null);
    setWriting(true);
    try {
      setProblem(await write(described));
    } catch (thrown) {
      setProblem((thrown as Error).message);
    } finally {
      setWriting(false);
    }
  };

  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <FieldDescription>{description}</FieldDescription>
      <ComposerField
        action={
          <Button
            aria-busy={writing}
            disabled={!described || writing}
            onClick={() => void ask()}
            size="sm"
            type="button"
            variant="secondary"
          >
            <IconSparkles />
            {writing ? "Writing…" : action}
          </Button>
        }
        hint="Enter to write, Shift+Enter for a new line"
      >
        <Textarea
          className={cn(COMPOSER_TEXTAREA, "min-h-16")}
          id={id}
          maxLength={1000}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter writes the rule. It must never reach the form around it, whose Enter saves.
            if (event.key !== "Enter" || event.shiftKey || isComposing(event))
              return;
            event.preventDefault();
            event.stopPropagation();
            void ask();
          }}
          placeholder={placeholder}
          rows={2}
          value={text}
        />
      </ComposerField>
      {problem ? <InsetNotice>{problem}</InsetNotice> : null}
    </Field>
  );
}

/**
 * "Describe the rule": a sentence in, a rule out, written by the deployment's own model.
 *
 * It fills nothing in by itself. `onWritten` hands the rule to the screen, which puts it in the CEL
 * field where the admin reads it, edits it if they want, and saves it themselves. A description that
 * only grants permission comes back as an allow rule, which these screens cannot add, so it is
 * answered here and never handed on.
 */
export function DescribeRule({
  onWritten,
}: {
  onWritten: (written: WrittenRule) => void;
}) {
  return (
    <DescribeField
      action="Write rule"
      description="Say in a sentence what no Bot may do, and your model writes the rule. A second reading that never sees your words says what the rule does."
      id="rule-description-english"
      label="Describe the rule"
      placeholder="Bots may not visit social media sites"
      write={async (described) => {
        const translation = await translatePolicyRule(described);
        if (translation.effect === "allow")
          return "That says what Bots may do. A rule here stops an action, so describe what no Bot may do.";
        onWritten({ ...translation, text: described });
        return null;
      }}
    />
  );
}
