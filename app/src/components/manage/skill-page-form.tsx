import { useForm } from "@tanstack/react-form";
import type { ReactNode } from "react";
import { PageCard, PageSection } from "@/components/layout/page-shell";
import {
  FormActionBar,
  InlineNotice,
  PrimaryAction,
} from "@/components/manage/liquid-parts";
import { SkillTools } from "@/components/skills/skill-tools";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type SkillFormValues, skillFormSchema } from "@/lib/skills/form";

/**
 * A deployment skill's form on a page of its own: writing one (`new-skill-page.tsx`) and editing one
 * (`skill-page.tsx`).
 *
 * The same fields, schema and tools picker as `SkillFields` in the Capabilities panel, laid out for
 * a page: everything a person types sits in ONE card, each field under its own label, and the tools
 * are the rows under it. It used to be three sections with the buttons after the last of them, so
 * on a new skill Save was below the fold before a word was written.
 *
 * `bar` floats Cancel and Save at the bottom of the page, for the screen that is only this form.
 * Without it the button sits in the card's footer, for a page that has other things on it which save
 * on their own.
 */
export function SkillPageForm({
  bar = false,
  cancel,
  defaultValues,
  error,
  onSubmit,
  slugLocked = false,
  submitLabel,
}: {
  bar?: boolean;
  /** The way out without saving, drawn before the submit button. */
  cancel?: ReactNode;
  defaultValues: SkillFormValues;
  error?: Error | null;
  onSubmit: (values: SkillFormValues) => Promise<unknown>;
  /**
   * Editing, where the command cannot change: the slug is the key, so saving under another one
   * would write a second skill and leave the first behind.
   */
  slugLocked?: boolean;
  submitLabel: string;
}) {
  const form = useForm({
    defaultValues,
    validators: { onSubmit: skillFormSchema },
    onSubmit: async ({ value }) => {
      await onSubmit(value);
    },
  });

  const submit = (
    <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
      {([canSubmit, isSubmitting]) => (
        <PrimaryAction
          disabled={!canSubmit || isSubmitting}
          size="md"
          type="submit"
        >
          {isSubmitting ? "Saving…" : submitLabel}
        </PrimaryAction>
      )}
    </form.Subscribe>
  );

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        form.handleSubmit();
      }}
    >
      <PageCard
        footer={
          bar ? undefined : (
            <>
              {cancel}
              {submit}
            </>
          )
        }
      >
        <FieldGroup>
          {/* Side by side from a tablet up: the name and what is typed to run it are one thought. */}
          <div className="grid gap-5 sm:grid-cols-2">
            <form.Field name="title">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>Title</FieldLabel>
                    <Input
                      aria-invalid={isInvalid}
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="Standup notes"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : (
                      <FieldDescription>
                        The name in the <code>/</code> menu.
                      </FieldDescription>
                    )}
                  </Field>
                );
              }}
            </form.Field>
            <form.Field name="slug">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>Command</FieldLabel>
                    <Input
                      aria-invalid={isInvalid}
                      className="font-mono"
                      disabled={slugLocked}
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      /*
                       * Lower-cased as they type, not refused afterwards. The server's pattern has
                       * no capitals in it, and "Standup" is a reasonable thing to type.
                       */
                      onChange={(event) =>
                        field.handleChange(event.target.value.toLowerCase())
                      }
                      placeholder="standup"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : (
                      <FieldDescription>
                        {slugLocked ? (
                          "A command can't change. To rename the skill, write a new one and delete this one."
                        ) : (
                          <>
                            What people type after <code>/</code>. Lower-case
                            letters, numbers and hyphens.
                          </>
                        )}
                      </FieldDescription>
                    )}
                  </Field>
                );
              }}
            </form.Field>
          </div>
          <form.Field name="summary">
            {(field) => {
              const isInvalid =
                field.state.meta.isTouched && !field.state.meta.isValid;
              return (
                <Field data-invalid={isInvalid}>
                  <FieldLabel htmlFor={field.name}>One-liner</FieldLabel>
                  <Input
                    aria-invalid={isInvalid}
                    id={field.name}
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Turns yesterday's work into a standup update"
                    value={field.state.value}
                  />
                  {isInvalid ? (
                    <FieldError errors={field.state.meta.errors} />
                  ) : (
                    <FieldDescription>
                      Shown beside the command in the <code>/</code> menu.
                      Optional.
                    </FieldDescription>
                  )}
                </Field>
              );
            }}
          </form.Field>
          <form.Field name="instructions">
            {(field) => {
              const isInvalid =
                field.state.meta.isTouched && !field.state.meta.isValid;
              return (
                <Field data-invalid={isInvalid}>
                  <FieldLabel htmlFor={field.name}>Instructions</FieldLabel>
                  {/* Prose written to a Bot, not code, so it is set in the page's own face. */}
                  <Textarea
                    aria-invalid={isInvalid}
                    className="min-h-48 leading-relaxed"
                    id={field.name}
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Summarise what I did yesterday in this conversation, then list what is left."
                    value={field.state.value}
                  />
                  {isInvalid ? (
                    <FieldError errors={field.state.meta.errors} />
                  ) : (
                    <FieldDescription>
                      What the Bot is told when someone uses this skill. Write
                      it as instructions to the Bot.
                    </FieldDescription>
                  )}
                </Field>
              );
            }}
          </form.Field>
        </FieldGroup>
        {!bar && error ? (
          <InlineNotice className="mt-5">{error.message}</InlineNotice>
        ) : null}
      </PageCard>

      {/* Rows that each open a dialog, so they are a list under the card, not a field inside it. */}
      <PageSection
        description="Using this skill loads these tools for that reply. It doesn't give access: a Bot only uses tools it already has."
        title="Tools"
      >
        <form.Field name="tools">
          {(field) => (
            <SkillTools
              onChange={field.handleChange}
              selected={field.state.value}
            />
          )}
        </form.Field>
      </PageSection>

      {bar ? (
        <>
          {error ? (
            <InlineNotice className="mt-8">{error.message}</InlineNotice>
          ) : null}
          <FormActionBar>
            {cancel}
            {submit}
          </FormActionBar>
        </>
      ) : null}
    </form>
  );
}
