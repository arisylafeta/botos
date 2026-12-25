import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  InlineNotice,
  FieldError as NoticeLine,
} from "@/components/connections/liquid-parts";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { InfoTip, PrimaryButton } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  type AddServerByUrlOutcome,
  addServerByUrlMutationOptions,
} from "@/lib/apps/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { setEnterpriseSettingMutationOptions } from "@/lib/enterprise/mutations";
import { enterpriseOverviewQueryOptions } from "@/lib/enterprise/queries";
import {
  type AddServerFormValues,
  addServerFormSchema,
} from "@/lib/plugins/form";
import { connectAccountMutationOptions } from "@/lib/plugins/mutations";
import { queryClient } from "@/query-client";

type Refusal = Extract<AddServerByUrlOutcome, { added: false }>;

/**
 * Connections, Add server: an MCP server OpenBot doesn't list, added by its address.
 *
 * Its own screen rather than a dialog over the tiles, because it takes a name, an address and, for
 * some servers, a key (the layout skill's Procedure 5). The server decides the rest. OpenBot asks it
 * how it is reached: one that signs people in sends this person straight to its sign-in page, and
 * one that needs nothing opens on its tools. A refusal it can offer a step for (a key, an admin's
 * approval) is drawn under the form with that step beside it.
 */
export function AddServerPage() {
  const navigate = useNavigate();
  const back = {
    label: "Connections",
    linkProps: { to: "/connections" as const },
  };
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /* A key is used by every Bot that uses the server, so only an admin gives one. Personal: the one person. */
  const mayGiveKey = personal || isOrganizationAdmin(me?.role);
  const add = useMutation(addServerByUrlMutationOptions(queryClient));
  const connect = useMutation(connectAccountMutationOptions("settings"));
  const approve = useMutation(setEnterpriseSettingMutationOptions(queryClient));
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);

  async function signIn(serverId: string, title: string) {
    setSigningIn(title);
    let start: Awaited<ReturnType<typeof connect.mutateAsync>>;
    try {
      start = await connect.mutateAsync(serverId);
    } catch (thrown) {
      setSigningIn(null);
      // Added, and the sign-in could not start: its page says so and offers Connect again.
      setRefusal({ added: false, error: (thrown as Error).message, serverId });
      return;
    }
    if (!start || !("authorizationUrl" in start)) {
      await navigate({ to: "/connections/$key", params: { key: serverId } });
      return;
    }
    /*
     * OpenBot Desktop opens the sign-in in the person's own browser and stays where it is, so it
     * waits on the server's page; the sign-in hands the person back to it when they are done.
     */
    if (desktopShell()) {
      await navigate({ to: "/connections/$key", params: { key: serverId } });
    }
    window.location.href = start.authorizationUrl;
  }

  async function submit(value: AddServerFormValues) {
    setRefusal(null);
    const outcome = await add.mutateAsync({
      title: value.title.trim(),
      url: value.url.trim(),
      ...(mayGiveKey && value.token.trim()
        ? { token: value.token.trim() }
        : {}),
    });
    if (!outcome.added) {
      setRefusal(outcome);
      return;
    }
    if (outcome.signIn) {
      await signIn(outcome.server.id, outcome.server.title);
      return;
    }
    await navigate({
      to: "/connections/$key",
      params: { key: outcome.server.id },
    });
  }

  const defaultValues: AddServerFormValues = { title: "", url: "", token: "" };
  const form = useForm({
    defaultValues,
    validators: { onSubmit: addServerFormSchema },
    onSubmit: ({ value }) => submit(value),
  });

  /** The admin's own step for a refused address: put it on the allowlist, then add it. */
  async function approveAndAdd() {
    const values = form.state.values;
    const overview = await queryClient.fetchQuery(
      enterpriseOverviewQueryOptions(),
    );
    const allowlist = overview.settings.mcpAllowlist;
    await approve.mutateAsync({
      key: "mcpAllowlist",
      value: {
        ...allowlist,
        servers: [...allowlist.servers, values.url.trim()],
      },
    });
    await submit(values);
  }

  const busy = add.isPending || connect.isPending || approve.isPending;

  return (
    <PageShell
      backButton={back}
      info="Add a custom MCP server by URL. If it requires sign-in, you'll be redirected next."
      title="Add server"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <PageCard
          className="border border-border bg-card/[0.97] bg-none shadow-xs backdrop-blur-none"
          footer={
            <>
              <Button
                className="h-10 px-4"
                render={(props) => <Link {...props} to="/connections" />}
                variant="outline"
              >
                Cancel
              </Button>
              <form.Subscribe
                selector={(state) => [state.canSubmit, state.isSubmitting]}
              >
                {([canSubmit, isSubmitting]) => (
                  <PrimaryButton
                    disabled={!canSubmit || isSubmitting || busy || !!signingIn}
                    size="md"
                    type="submit"
                  >
                    {signingIn
                      ? "Opening sign-in…"
                      : isSubmitting || add.isPending
                        ? "Adding…"
                        : "Add server"}
                  </PrimaryButton>
                )}
              </form.Subscribe>
            </>
          }
        >
          <FieldGroup>
            <form.Field name="title">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>Name</FieldLabel>
                    <Input
                      aria-invalid={isInvalid}
                      autoComplete="off"
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="Figma"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <NoticeLine>
                        {firstError(field.state.meta.errors)}
                      </NoticeLine>
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            <form.Field name="url">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <div className="flex items-center gap-1">
                      <FieldLabel htmlFor={field.name}>
                        Server address
                      </FieldLabel>
                      <InfoTip label="About server address">
                        The MCP server's URL from its documentation (usually
                        ends in /mcp).
                      </InfoTip>
                    </div>
                    <Input
                      aria-invalid={isInvalid}
                      autoComplete="off"
                      id={field.name}
                      inputMode="url"
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="https://mcp.figma.com/mcp"
                      spellCheck={false}
                      type="url"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <NoticeLine>
                        {firstError(field.state.meta.errors)}
                      </NoticeLine>
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            {mayGiveKey ? (
              <form.Field name="token">
                {(field) => (
                  <Field>
                    <div className="flex items-center gap-1">
                      <FieldLabel htmlFor={field.name}>
                        Key{" "}
                        <span className="font-normal text-muted-foreground">
                          (optional)
                        </span>
                      </FieldLabel>
                      <InfoTip label="About key">
                        Only if the server gave you an API key or token. Leave
                        blank for servers you sign in to.
                      </InfoTip>
                    </div>
                    <Input
                      autoComplete="off"
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="Paste the key or token"
                      type="password"
                      value={field.state.value}
                    />
                  </Field>
                )}
              </form.Field>
            ) : null}
          </FieldGroup>

          {refusal ? (
            <RefusalNotice
              busy={busy}
              mayGiveKey={mayGiveKey}
              onApprove={() => void approveAndAdd()}
              refusal={refusal}
            />
          ) : null}
          {approve.error ? (
            <NoticeLine className="mt-5">{approve.error.message}</NoticeLine>
          ) : null}
          {signingIn && desktopShell() ? (
            <InlineNotice className="mt-5" quiet role="status" tone="info">
              Finish signing in to {signingIn} in your browser.
            </InlineNotice>
          ) : null}
        </PageCard>
      </form>
    </PageShell>
  );
}

/**
 * A field's one sentence. An empty address fails two rules at once (it is missing, and it is not a
 * full address); the first is the one to fix, and a list of both read as two problems.
 */
function firstError(errors: ReadonlyArray<{ message?: string } | undefined>) {
  return errors.find((error) => error?.message)?.message ?? null;
}

/** Why the server wasn't added, and the one step that would let it be, where there is one. */
function RefusalNotice({
  refusal,
  mayGiveKey,
  busy,
  onApprove,
}: {
  refusal: Refusal;
  mayGiveKey: boolean;
  busy: boolean;
  onApprove: () => void;
}) {
  const sentence =
    refusal.code === "needs-key" && !mayGiveKey
      ? "Only an admin can add a server that requires a key."
      : refusal.error;
  return (
    <InlineNotice
      action={
        refusal.code === "not-approved" && mayGiveKey ? (
          <Button
            disabled={busy}
            onClick={onApprove}
            size="sm"
            type="button"
            variant="secondary"
          >
            Approve and add
          </Button>
        ) : refusal.serverId ? (
          <Button
            render={(props) => (
              <Link
                {...props}
                params={{ key: refusal.serverId ?? "" }}
                to="/connections/$key"
              />
            )}
            size="sm"
            variant="secondary"
          >
            Open it
          </Button>
        ) : undefined
      }
      className="mt-5 break-words"
      data-testid="add-server-refusal"
      quiet
    >
      {sentence}
    </InlineNotice>
  );
}
