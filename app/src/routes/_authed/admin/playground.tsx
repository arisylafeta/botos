import { OpenGenerativeUIActivityRenderer } from "@copilotkit/react-core/v2";
import { IconDots, IconFolderOpen, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  SidebarToggle,
  useSidebarToggleVisible,
} from "@/components/layout/sidebar-toggle";
import {
  Loading,
  PrimaryButton,
  type SegmentedTabOption,
  SegmentedTabs,
  ShimmerText,
  useConfirm,
} from "@/components/liquid";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  deletePlaygroundComponentMutationOptions,
  type PlaygroundDraftInput,
  publishPlaygroundMutationOptions,
  savePlaygroundDraftMutationOptions,
} from "@/lib/components/mutations";
import {
  type PlaygroundRecord,
  playgroundListQueryOptions,
} from "@/lib/components/queries";
import { cn } from "@/lib/utils";

/**
 * Browser-authored components are edited as drafts, previewed in the production sandbox renderer,
 * and used by conversations only after publishing.
 */
export const Route = createFileRoute("/_authed/admin/playground")({
  component: PlaygroundPage,
});

const STARTER = {
  slug: "",
  title: "",
  description: "",
  html: `<div class="card">\n  <h3 id="title">Untitled</h3>\n  <p id="body"></p>\n</div>`,
  css: `.card { font: 14px system-ui; border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; }\n.card h3 { margin: 0 0 4px; font-size: 15px; }`,
  jsFunctions: `// The arguments are on window.__args by the time this runs.\nconst args = window.__args || {};\ndocument.getElementById("title").textContent = args.title || "Untitled";\ndocument.getElementById("body").textContent = args.body || "";`,
  argumentSchema: `{\n  "type": "object",\n  "properties": {\n    "title": { "type": "string" },\n    "body": { "type": "string" }\n  }\n}`,
  sampleArguments: `{\n  "title": "A worked example",\n  "body": "Edit the panels on the left and this redraws."\n}`,
};

type Draft = typeof STARTER;

type JsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string };

type PlaygroundValidation =
  | { ok: true; input: PlaygroundDraftInput }
  | {
      ok: false;
      fields: { argumentSchema?: string; sampleArguments?: string };
    };

function jsonKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function parseJsonObject(raw: string, label: string): JsonObjectResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (thrown) {
    const reason =
      thrown instanceof SyntaxError ? thrown.message : "invalid JSON";
    return { ok: false, message: `${label} must be valid JSON: ${reason}` };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      message: `${label} must be a JSON object, not ${jsonKind(value)}.`,
    };
  }

  return { ok: true, value: value as Record<string, unknown> };
}

export function validatePlaygroundDraft(draft: Draft): PlaygroundValidation {
  const schema = parseJsonObject(
    draft.argumentSchema,
    "Arguments (JSON Schema)",
  );
  const sample = parseJsonObject(draft.sampleArguments, "Sample arguments");
  if (!schema.ok || !sample.ok) {
    return {
      ok: false,
      fields: {
        ...(!schema.ok ? { argumentSchema: schema.message } : {}),
        ...(!sample.ok ? { sampleArguments: sample.message } : {}),
      },
    };
  }

  return {
    ok: true,
    input: {
      slug: draft.slug,
      title: draft.title,
      description: draft.description,
      html: draft.html,
      css: draft.css,
      jsFunctions: draft.jsFunctions,
      argumentSchema: schema.value,
      sampleArguments: sample.value,
    },
  };
}

type EditorTab = "html" | "css" | "js" | "arguments";

const EDITORS: readonly SegmentedTabOption<EditorTab>[] = [
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "js", label: "JavaScript" },
  { value: "arguments", label: "Arguments" },
];

/* A phone's four tabs, short enough to fit its card: "JavaScript" and "Arguments" ran out of the track. */
const PHONE_EDITORS: readonly SegmentedTabOption<EditorTab>[] = [
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "js", label: "JS", "aria-label": "JavaScript" },
  { value: "arguments", label: "Args", "aria-label": "Arguments" },
];

type Pane = "edit" | "preview";

const PANES: readonly SegmentedTabOption<Pane>[] = [
  { value: "edit", label: "Edit" },
  { value: "preview", label: "Preview" },
];

/** A card that holds an inset 12px surface 4px inside it, so it is 16px. */
const CARD = "liquid-card rounded-[16px]";

function PlaygroundPage() {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const queryClient = useQueryClient();
  const saved = useQuery(playgroundListQueryOptions());
  const components = saved.data ?? [];
  const [draft, setDraft] = useState<Draft>(STARTER);
  /** Which of the four code fields the editor card shows. The draft holds all of them. */
  const [editor, setEditor] = useState<EditorTab>("html");
  const showToggle = useSidebarToggleVisible();
  /** On a phone, which of the two panes is on screen. Both are, from `lg` up. */
  const [pane, setPane] = useState<Pane>("edit");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const set = (field: keyof Draft) => (value: string) => {
    setError(null);
    setNotice(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const validation = validatePlaygroundDraft(draft);
  const sample = validation.ok ? validation.input.sampleArguments : null;
  const jsonProblem = !validation.ok;

  /* Every write here reports into the same banner, so they share one failure handler. */
  const report = { onError: (thrown: Error) => setError(thrown.message) };
  const saveDraft = useMutation({
    ...savePlaygroundDraftMutationOptions(queryClient),
    ...report,
  });
  const publishDraft = useMutation({
    ...publishPlaygroundMutationOptions(queryClient),
    ...report,
  });
  const removeComponent = useMutation({
    ...deletePlaygroundComponentMutationOptions(queryClient),
    ...report,
  });
  const busy =
    saveDraft.isPending || publishDraft.isPending || removeComponent.isPending;
  const canWrite = Boolean(draft.slug && draft.title) && validation.ok && !busy;

  const input = (): PlaygroundDraftInput | null => {
    const current = validatePlaygroundDraft(draft);
    if (!current.ok) {
      setNotice(null);
      setError(
        Object.values(current.fields)[0] ??
          "Fix the JSON fields before saving.",
      );
      return null;
    }
    return current.input;
  };

  const save = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    saveDraft.mutate(payload, { onSuccess: () => setNotice("Draft saved.") });
  };

  const publish = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    publishDraft.mutate(payload, { onSuccess: () => setNotice("Published.") });
  };

  /*
   * Deleting does not come back, so it is asked first, in the glass alert, by name: what is agreed
   * to says which component it removes.
   */
  const remove = async (name: string) => {
    const agreed = await confirm({
      title: `Delete “${name}”?`,
      description:
        "It's removed from this organization, and no Bot can draw it. You can't undo this.",
      confirmLabel: "Delete",
    });
    if (!agreed) return;
    setError(null);
    removeComponent.mutate(name);
  };

  const load = (component: PlaygroundRecord) => {
    // On a phone the list is on the Preview pane: opening one goes to where it is edited.
    setPane("edit");
    setDraft({
      slug: component.name.replace(/^custom_/, ""),
      title: component.title,
      description: component.draftDescription,
      html: component.draftHtml,
      css: component.draftCss,
      jsFunctions: component.draftJsFunctions,
      argumentSchema: JSON.stringify(component.draftArgumentSchema, null, 2),
      sampleArguments: JSON.stringify(component.sampleArguments, null, 2),
    });
  };

  return (
    /*
     * THE ONE PAGE THAT KEEPS ITS OWN GEOMETRY. Everything else in admin is a column you scroll;
     * this is an editor beside a live preview, and the preview is the entire point: put it in the
     * standard prose column and it lands below the fold, so you would be typing at something you
     * cannot see. It takes the header and the controls, and keeps the two panes.
     */
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The toggle in a bar of its own, as every other screen draws it, and the title under it. */}
      {showToggle ? (
        <div className="flex h-12 w-full shrink-0 items-center px-3 md:h-14">
          <SidebarToggle />
        </div>
      ) : null}
      <header
        className={cn(
          "flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 md:px-6",
          showToggle ? "pt-2 md:pt-4" : "pt-4 md:pt-5",
        )}
      >
        {/* Inline, not in a band of its own: this screen is an editor beside a live preview and
            every 48px of height is taken from the thing being previewed. */}
        <div className="min-w-0">
          <h1 className="font-semibold text-xl leading-tight tracking-[-0.018em] md:text-2xl">
            Playground
          </h1>
          <p className="mt-1 max-w-[60ch] text-pretty text-muted-foreground text-sm leading-relaxed">
            Write a component and publish it without redeploying. Your edits are
            a draft. Conversations only show what is published.
          </p>
        </div>
        <div className="flex flex-row items-center gap-2 max-sm:w-full max-sm:justify-end">
          {notice ? (
            <StatusPill className="mr-1" role="status" tone="success">
              {notice}
            </StatusPill>
          ) : null}
          <Button
            disabled={!canWrite}
            onClick={save}
            size="sm"
            type="button"
            variant="secondary"
          >
            Save draft
          </Button>
          <PrimaryButton
            size="sm"
            /* `publish` saves first, since publishing acts on the stored draft, not the editors. */
            disabled={!canWrite}
            onClick={publish}
            type="button"
          >
            Publish
          </PrimaryButton>
        </div>
      </header>

      {error ? (
        <InlineNotice className="mx-4 mt-3 md:mx-6" title="That didn't save">
          {error}
        </InlineNotice>
      ) : null}

      {/* On a phone the two panes are two tabs, so the preview is one tap from the editor and not
          a long scroll below it. */}
      <div className="flex px-4 pt-3 md:px-6 lg:hidden">
        <SegmentedTabs
          aria-label="Pane"
          className="w-full"
          onValueChange={setPane}
          options={PANES}
          value={pane}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-auto px-4 pt-4 pb-6 md:px-6 lg:grid-cols-2">
        <div
          className={cn(
            "flex min-w-0 flex-col gap-4",
            pane === "preview" && "max-lg:hidden",
          )}
        >
          <div className={cn(CARD, "flex flex-col gap-4 p-4")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label="Name"
                onChange={set("slug")}
                placeholder="refund_card"
                value={draft.slug}
              />
              <TextField
                label="Title"
                onChange={set("title")}
                placeholder="Refund card"
                value={draft.title}
              />
            </div>
            <TextField
              label="What the model is told about it"
              multiline
              onChange={set("description")}
              placeholder="Show a refund with its amount, reason and status."
              value={draft.description}
            />
          </div>

          {/*
           * One editor, four fields. Each tab shows one of them and the draft holds all four, so
           * switching tabs loses nothing. The body is one fixed height, so the card does not
           * change size from tab to tab.
           */}
          <div className={cn(CARD, "flex flex-col gap-3 p-4")}>
            <div className="flex flex-row flex-wrap items-center justify-between gap-2">
              <SegmentedTabs
                aria-label="Code"
                className="max-sm:hidden"
                onValueChange={setEditor}
                options={EDITORS}
                value={editor}
              />
              <SegmentedTabs
                aria-label="Code"
                className="sm:hidden"
                onValueChange={setEditor}
                options={PHONE_EDITORS}
                value={editor}
              />
              {jsonProblem && editor !== "arguments" ? (
                <button
                  className={cn(
                    surface.focus,
                    "rounded-full px-2 py-1 text-destructive text-xs underline-offset-4 hover:underline",
                  )}
                  onClick={() => setEditor("arguments")}
                  type="button"
                >
                  Arguments has a JSON error
                </button>
              ) : null}
            </div>
            <div className="flex h-96 flex-col gap-3">
              {editor === "html" ? (
                <CodeField
                  label="HTML"
                  labelHidden
                  onChange={set("html")}
                  value={draft.html}
                />
              ) : editor === "css" ? (
                <CodeField
                  label="CSS"
                  labelHidden
                  onChange={set("css")}
                  value={draft.css}
                />
              ) : editor === "js" ? (
                <CodeField
                  label="JavaScript"
                  labelHidden
                  onChange={set("jsFunctions")}
                  value={draft.jsFunctions}
                />
              ) : (
                <>
                  <CodeField
                    error={
                      !validation.ok
                        ? validation.fields.argumentSchema
                        : undefined
                    }
                    label="Arguments (JSON Schema)"
                    onChange={set("argumentSchema")}
                    value={draft.argumentSchema}
                  />
                  <CodeField
                    error={
                      !validation.ok
                        ? validation.fields.sampleArguments
                        : undefined
                    }
                    label="Sample arguments"
                    onChange={set("sampleArguments")}
                    value={draft.sampleArguments}
                  />
                </>
              )}
            </div>
          </div>
        </div>

        <div
          className={cn(
            "flex min-w-0 flex-col gap-4",
            pane === "edit" && "max-lg:hidden",
          )}
        >
          {/*
           * The preview draws in the production sandbox, whose frame is white whatever the theme.
           * So it sits as a sheet of paper on the app's wash: in dark mode a framed sheet reads as
           * meant, where a white card edge to edge read as a hole in the page.
           */}
          <section
            aria-label="Preview"
            className={cn(CARD, "flex flex-col gap-3 p-1")}
          >
            <div className="flex flex-row items-center justify-between gap-2 px-3 pt-3">
              <h2 className="font-medium text-sm">Preview</h2>
              <span className="text-muted-foreground text-xs">
                Drawn with the sample arguments
              </span>
            </div>
            <div className="glass-backdrop flex min-h-64 flex-col justify-center gap-2 rounded-[12px] p-4 ring-1 ring-hairline ring-inset md:p-6">
              {sample === null ? (
                <p className="text-center text-destructive text-sm">
                  {validation.ok
                    ? "The sample arguments aren't available."
                    : (validation.fields.sampleArguments ??
                      "Fix the JSON fields before previewing.")}
                </p>
              ) : (
                /*
                 * The frame says what the sheet is: the name a Bot calls it by over the sandbox's
                 * own white page, so in dark mode the sheet reads as a document on a desk.
                 */
                <figure className="flex flex-col gap-2">
                  <figcaption className="flex flex-row items-center justify-between gap-2 px-1">
                    <span
                      className="truncate font-mono text-muted-foreground text-xs"
                      title={`custom_${draft.slug || "untitled"}`}
                    >
                      custom_{draft.slug || "untitled"}
                    </span>
                    <StatusPill tone="neutral">Sandbox</StatusPill>
                  </figcaption>
                  <div className="overflow-hidden rounded-[8px] shadow-glass-2 ring-1 ring-foreground/10">
                    <OpenGenerativeUIActivityRenderer
                      activityType="open-generative-ui"
                      agent={null}
                      content={{
                        css: draft.css,
                        cssComplete: true,
                        html: [draft.html],
                        htmlComplete: true,
                        // Provide sample args in the same sandbox evaluation as the component code.
                        jsFunctions: `window.__args = ${JSON.stringify(sample)};\n${draft.jsFunctions}`,
                        jsFunctionsComplete: true,
                        generating: false,
                      }}
                      key={`${draft.html}${draft.css}${draft.jsFunctions}${draft.sampleArguments}`}
                      message={null}
                    />
                  </div>
                </figure>
              )}
            </div>
          </section>

          <section
            aria-label="Saved here"
            className={cn(CARD, "flex flex-col p-1")}
          >
            <div className="flex flex-col gap-0.5 px-3 pt-3 pb-2">
              <h2 className="font-medium text-sm">Saved here</h2>
              <p className="text-pretty text-muted-foreground text-xs leading-relaxed">
                Publishing makes it available to every Bot. Turn it off for one
                Bot on the UI components page.
              </p>
            </div>
            {saved.isPending ? (
              <Loading
                className="flex flex-col gap-3 px-3 py-3"
                label="Loading saved components"
              >
                <ShimmerText w="40%" />
                <ShimmerText w="55%" />
              </Loading>
            ) : saved.error ? (
              <InlineNotice
                className="m-1 border-0 shadow-none"
                onRetry={() => void saved.refetch()}
                retrying={saved.isRefetching}
              >
                Couldn't load what is saved here.
              </InlineNotice>
            ) : components.length === 0 ? (
              <p
                className={cn(
                  surface.inset,
                  "m-1 px-3 py-3 text-muted-foreground text-sm",
                )}
              >
                Nothing saved yet. Save a draft to see it here.
              </p>
            ) : (
              <ul className="flex flex-col">
                {components.map((component, index) => (
                  <li key={component.name}>
                    {index === 0 ? null : <div className={surface.divider} />}
                    <div className="flex min-h-12 flex-row items-center justify-between gap-3 px-3 py-2.5">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span
                          className="truncate font-mono text-[0.8125rem]"
                          title={component.name}
                        >
                          {component.name}
                        </span>
                        <span className="flex flex-row flex-wrap items-center gap-1.5">
                          <StatusPill
                            dot
                            tone={component.published ? "success" : "neutral"}
                          >
                            {component.published
                              ? `Published, revision ${component.revision}`
                              : "Draft"}
                          </StatusPill>
                          <span className="text-muted-foreground text-xs">
                            {component.published
                              ? component.hasUnpublishedChanges
                                ? "Edited since publishing"
                                : null
                              : "No Bot can draw it"}
                          </span>
                        </span>
                      </div>
                      {/* Two actions beside the name on a wide screen; one menu on a phone. */}
                      <div className="flex flex-row items-center gap-2 max-sm:hidden">
                        <Button
                          onClick={() => load(component)}
                          size="sm"
                          type="button"
                          variant="secondary"
                        >
                          Open
                        </Button>
                        <Button
                          aria-label={`Delete ${component.name}`}
                          onClick={() => void remove(component.name)}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <IconTrash />
                        </Button>
                      </div>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={`More for ${component.name}`}
                              className="sm:hidden"
                              size="icon-sm"
                              type="button"
                              variant="ghost"
                            >
                              <IconDots />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end" className="w-auto">
                          <DropdownMenuItem
                            className="whitespace-nowrap"
                            onClick={() => load(component)}
                          >
                            <IconFolderOpen />
                            Open
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="whitespace-nowrap"
                            onClick={() => void remove(component.name)}
                            variant="destructive"
                          >
                            <IconTrash />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {confirmDialog}
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** A sentence, which a one-line field cut off at the card's edge on a phone. */
  multiline?: boolean;
}) {
  /*
   * An explicit `htmlFor`, not a wrapping label. The label used to wrap a bare `<input>`; now that
   * the control is a component the association has to be written down rather than implied by
   * nesting, or it exists for sighted people only.
   */
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {multiline ? (
        <Textarea
          className="min-h-0 resize-none"
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          rows={2}
          value={value}
        />
      ) : (
        <Input
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          value={value}
        />
      )}
    </Field>
  );
}

/**
 * One code field of the editor card. It takes its share of the card's fixed height, so one field
 * fills the card and two split it.
 */
function CodeField({
  label,
  value,
  onChange,
  error,
  labelHidden = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  /** The tab above already names the one field under it: the label is kept for a screen reader. */
  labelHidden?: boolean;
}) {
  const id = useId();
  return (
    <Field className="min-h-0 flex-1" data-invalid={Boolean(error)}>
      <FieldLabel className={cn(labelHidden && "sr-only")} htmlFor={id}>
        {label}
      </FieldLabel>
      <Textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={Boolean(error)}
        className="min-h-0 flex-1 resize-none font-mono text-[0.8125rem] leading-relaxed [tab-size:2]"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        value={value}
      />
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}
