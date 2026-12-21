import { IconDots, IconPlugConnected, IconPlus } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import {
  FieldError,
  InlineNotice,
  type PillTone,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { useConfirm } from "@/components/liquid";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  addMemorySourceMutationOptions,
  availableMemorySourcesQueryOptions,
  type MemorySource,
  memorySourceActionMutationOptions,
  memorySourcesQueryOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

/**
 * Connected apps a Bot reads facts from. Given a Bot, only that Bot's sources, and a new one is that
 * Bot's without asking.
 *
 * Each source is a row; adding one is a dialog behind the section's action. The draft lives here
 * rather than in the dialog, so the Bot's read actions are already loaded when it opens.
 */
export function MemorySources({ agentId: fixedBot }: { agentId?: string }) {
  const sources = useQuery(memorySourcesQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const [adding, setAdding] = useState(false);
  const [pickedBot, setAgentId] = useState("");
  const agentId = fixedBot ?? pickedBot;
  const [toolRef, setToolRef] = useState("");
  const [title, setTitle] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const id = useId();
  const tools = useQuery(availableMemorySourcesQueryOptions(agentId));
  const chosen = tools.data?.find((tool) => tool.ref === toolRef);
  const properties = chosen?.inputSchema.properties;
  const settings =
    properties && typeof properties === "object" && !Array.isArray(properties)
      ? Object.entries(properties).flatMap(([name, value]) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? [
                {
                  name,
                  schema: value as {
                    type?: string;
                    title?: string;
                    description?: string;
                    enum?: unknown[];
                  },
                },
              ]
            : [],
        )
      : [];
  const required = Array.isArray(chosen?.inputSchema.required)
    ? chosen.inputSchema.required
    : [];
  const add = useMutation(addMemorySourceMutationOptions(queryClient));
  const action = useMutation(memorySourceActionMutationOptions(queryClient));
  // One alert for the whole list, so no row carries a glass pane of its own.
  const { confirm, dialog } = useConfirm();
  const shown = (sources.data ?? []).filter(
    (source) => fixedBot === undefined || source.botId === fixedBot,
  );
  return (
    <PageSection
      action={
        <Button
          onClick={() => {
            // The draft is kept on purpose; the last attempt's failure is not.
            setError("");
            add.reset();
            setAdding(true);
          }}
          size="sm"
          variant="secondary"
        >
          <IconPlus />
          Add source
        </Button>
      }
      description="Apps you connected that this Bot can read show up here, and you can add more. Sources refresh every 15 minutes. Only this Bot sees what they hold."
      title="App sources"
    >
      {sources.isPending ? (
        <LoadingRows label="Loading this Bot's sources" rows={2} />
      ) : sources.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void sources.refetch()}
          retrying={sources.isFetching}
        >
          {sources.error.message}
        </InlineNotice>
      ) : shown.length === 0 ? (
        // No button here: Add source is on the section's own line, just above.
        <PageEmpty icon={IconPlugConnected} title="No sources yet">
          Apps this Bot can read from show up here.
        </PageEmpty>
      ) : (
        <PageRows className="liquid-fade-in">
          {shown.map((source, index) => (
            <Fragment key={source.id}>
              {index > 0 ? <Separator /> : null}
              <SourceRow
                busy={action.isPending}
                onAction={(name) =>
                  action.mutate({ sourceId: source.id, name })
                }
                onRemove={async () => {
                  if (
                    await confirm({
                      title: `Remove “${source.title}”?`,
                      description:
                        "This Bot stops reading it. What it already learned stays in Memory.",
                      confirmLabel: "Remove Source",
                    })
                  )
                    action.mutate({ sourceId: source.id, name: "remove" });
                }}
                source={source}
              />
            </Fragment>
          ))}
        </PageRows>
      )}
      {action.error && (
        <InlineNotice className="mt-3">{action.error.message}</InlineNotice>
      )}
      {dialog}
      <Dialog onOpenChange={setAdding} open={adding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a source</DialogTitle>
            <DialogDescription>
              Supabots reads it now, then every 15 minutes while it's on.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={id}
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const values: Record<string, unknown> = {};
                  for (const setting of settings) {
                    const value = args[setting.name];
                    if (!value) continue;
                    if (
                      setting.schema.type === "number" ||
                      setting.schema.type === "integer"
                    ) {
                      const number = Number(value);
                      if (!Number.isFinite(number))
                        throw new Error(`Enter a number for ${setting.name}.`);
                      values[setting.name] = number;
                    } else if (setting.schema.type === "boolean")
                      values[setting.name] = value === "true";
                    else if (setting.schema.type === "array")
                      values[setting.name] = value
                        .split("\n")
                        .map((entry) => entry.trim())
                        .filter(Boolean);
                    else if (setting.schema.type === "object")
                      throw new Error(
                        "This one has settings Supabots can't show. Choose another.",
                      );
                    else values[setting.name] = value;
                  }
                  setError("");
                  add.mutate(
                    {
                      botId: agentId,
                      toolRef,
                      title,
                      args: values,
                    },
                    {
                      onSuccess: () => {
                        setTitle("");
                        setAdding(false);
                      },
                    },
                  );
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Check the source settings.",
                  );
                }
              }}
            >
              <FieldGroup>
                {fixedBot === undefined ? (
                  <Field>
                    <FieldLabel htmlFor={`${id}-bot`}>Bot</FieldLabel>
                    <Select
                      items={bots.data?.map((bot) => ({
                        value: bot.id,
                        label: bot.name,
                      }))}
                      onValueChange={(value) => {
                        setAgentId(value ?? "");
                        setToolRef("");
                      }}
                      required
                      value={agentId || null}
                    >
                      <SelectTrigger className="w-full" id={`${id}-bot`}>
                        <SelectValue placeholder="Choose a Bot" />
                      </SelectTrigger>
                      <SelectContent>
                        {bots.data?.map((bot) => (
                          <SelectItem key={bot.id} value={bot.id}>
                            {bot.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                <Field>
                  <FieldLabel htmlFor={`${id}-action`}>What to read</FieldLabel>
                  <Select
                    items={tools.data?.map((tool) => ({
                      value: tool.ref,
                      label: tool.title,
                    }))}
                    onValueChange={(value) => {
                      setToolRef(value ?? "");
                      setArgs({});
                    }}
                    required
                    value={toolRef || null}
                  >
                    <SelectTrigger className="w-full" id={`${id}-action`}>
                      <SelectValue placeholder="Choose what to read" />
                    </SelectTrigger>
                    <SelectContent>
                      {tools.data?.map((tool) => (
                        <SelectItem key={tool.ref} value={tool.ref}>
                          {tool.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {chosen?.description ? (
                    <FieldDescription>{chosen.description}</FieldDescription>
                  ) : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-name`}>Source name</FieldLabel>
                  <Input
                    id={`${id}-name`}
                    required
                    maxLength={160}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="My project documents"
                  />
                </Field>
                {settings.map(({ name, schema }) => (
                  <Field key={name}>
                    {/* `arg-` keeps a setting called `name` or `bot` off the fixed fields' ids. */}
                    <FieldLabel htmlFor={`${id}-arg-${name}`}>
                      {schema.title || name.replaceAll("_", " ")}
                      {required.includes(name) ? " *" : ""}
                    </FieldLabel>
                    {schema.type === "boolean" || schema.enum ? (
                      <Select
                        onValueChange={(value) =>
                          setArgs({ ...args, [name]: value ?? "" })
                        }
                        required={required.includes(name)}
                        value={args[name] || null}
                      >
                        <SelectTrigger
                          className="w-full"
                          id={`${id}-arg-${name}`}
                        >
                          <SelectValue placeholder="Choose a value" />
                        </SelectTrigger>
                        <SelectContent>
                          {(schema.enum ?? ["true", "false"]).map((value) => (
                            <SelectItem
                              key={String(value)}
                              value={String(value)}
                            >
                              {String(value)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        id={`${id}-arg-${name}`}
                        type={
                          schema.type === "number" || schema.type === "integer"
                            ? "number"
                            : "text"
                        }
                        required={required.includes(name)}
                        value={args[name] ?? ""}
                        onChange={(event) =>
                          setArgs({ ...args, [name]: event.target.value })
                        }
                      />
                    )}
                    {schema.description && (
                      <FieldDescription>{schema.description}</FieldDescription>
                    )}
                  </Field>
                ))}
              </FieldGroup>
            </form>
            {(error || add.error || tools.error) && (
              <FieldError>
                {error || add.error?.message || tools.error?.message}
              </FieldError>
            )}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setAdding(false)} size="sm" variant="ghost">
              Cancel
            </Button>
            <Button
              disabled={add.isPending || !toolRef}
              form={id}
              size="sm"
              type="submit"
            >
              {add.isPending ? "Reading source…" : "Add and sync source"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}

/** A date and a time, short enough to sit in a row's one meta line. */
const WHEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** What a source is doing, in the pill at its row's end. */
function sourceState(source: MemorySource): { label: string; tone: PillTone } {
  if (!source.enabled) return { label: "Turned off", tone: "neutral" };
  if (source.syncError) return { label: "Couldn't read", tone: "danger" };
  if (source.syncStatus === "succeeded")
    return { label: "Up to date", tone: "success" };
  if (source.syncStatus === "running")
    return { label: "Reading", tone: "accent" };
  return { label: "Waiting", tone: "neutral" };
}

/**
 * One source, drawn as a memory is: its name, one line under it, and at the row's end how it is
 * doing (a pill), whether the Bot reads it (a switch) and a menu with the rest (Sync now, Remove).
 * The line under the name is when it was last read, or why the last read failed.
 */
function SourceRow({
  source,
  busy,
  onAction,
  onRemove,
}: {
  source: MemorySource;
  busy: boolean;
  onAction: (name: "sync" | "enable" | "disable") => void;
  onRemove: () => void;
}) {
  const state = sourceState(source);
  const lastRead = source.lastSyncAt
    ? `Last read ${WHEN.format(new Date(source.lastSyncAt))}`
    : "Not read yet";
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconPlugConnected />
      </ItemMedia>
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="block w-full truncate" title={source.title}>
          {source.title}
        </ItemTitle>
        {source.enabled && source.syncError ? (
          <FieldError className="text-xs max-sm:text-sm">
            {source.syncError}
          </FieldError>
        ) : (
          <ItemDescription className="truncate tabular-nums" title={lastRead}>
            {lastRead}
          </ItemDescription>
        )}
      </ItemContent>
      {/* On a phone the cluster is the row's last line: the switch with its words, then the rest. */}
      <ItemActions className="gap-2 max-sm:basis-full max-sm:justify-end max-sm:pl-11">
        {/* Binary and immediate: it refreshes, or stops refreshing, when switched. */}
        <div className="flex items-center gap-2 text-muted-foreground text-sm max-sm:mr-auto max-sm:min-h-11 sm:order-2">
          <Switch
            aria-label={`Read ${source.title}`}
            checked={source.enabled}
            disabled={busy}
            onCheckedChange={(enabled) =>
              onAction(enabled ? "enable" : "disable")
            }
          />
          <span aria-hidden="true" className="sm:hidden">
            Read this
          </span>
        </div>
        <StatusPill className="sm:order-1" dot tone={state.tone}>
          {state.label}
        </StatusPill>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for ${source.title}`}
                className="max-sm:size-11 sm:order-3"
                size="icon-sm"
                variant="ghost"
              >
                <IconDots />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={!source.enabled || busy}
                onClick={() => onAction("sync")}
              >
                Sync now
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy}
                onClick={onRemove}
                variant="destructive"
              >
                Remove
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}
