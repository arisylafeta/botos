import {
  IconCircleCheck,
  IconCircleX,
  IconKey,
  IconLock,
  IconPointer,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Loading, ShimmerBar, ShimmerText } from "@/components/liquid";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  cancelSignInMutationOptions,
  confirmSavedLoginMutationOptions,
  finishSignInMutationOptions,
  submitSignInCodeMutationOptions,
  submitSignInMutationOptions,
  takeOverSignInMutationOptions,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  signInRequestQueryOptions,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The private sign-in form.
 *
 * Outside the conversation on purpose: what is typed here goes to the server in one request and from
 * there straight into the Bot's browser. It is never a chat message, a tool argument or a tool
 * result, so the model never sees it, and the transcript never holds it. The password lives in this
 * component's state until it is sent and is cleared the moment it is.
 *
 * Four answers: type a login, confirm a saved one, take over the browser, or decline.
 *
 * A verification code is never asked for here up front. If the site, once it has the password, sends
 * one, the server reports `code_required` and this form asks for that code alone, then sends it on
 * its own, cleared from state the same way.
 */
export function SignInForm({
  requestId,
  inDialog = false,
  standalone = false,
}: {
  requestId: string;
  /** Drawn in the page's own frosted pane (`AuthShell`), which already names the site and the reason. */
  standalone?: boolean;
  /** Drawn in the chat's sign-in dialog rather than on the page of its own. */
  inDialog?: boolean;
}) {
  const request = useQuery({
    ...signInRequestQueryOptions(requestId),
    // Polled so a takeover finishing elsewhere, or the request expiring, shows here.
    refetchInterval: (query) =>
      query.state.data && FINAL_SIGN_IN.includes(query.state.data.status)
        ? false
        : 3_000,
  });
  const submit = useMutation(submitSignInMutationOptions(queryClient));
  const submitCode = useMutation(submitSignInCodeMutationOptions(queryClient));
  const confirmSaved = useMutation(
    confirmSavedLoginMutationOptions(queryClient),
  );
  const takeOver = useMutation(takeOverSignInMutationOptions(queryClient));
  const finish = useMutation(finishSignInMutationOptions(queryClient));
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [save, setSave] = useState(false);
  const id = useId();
  /*
   * Sections are spaced by the stack they stand in (the dialog body's gap, or the page pane's), so
   * none carries a top margin of its own.
   */
  const section = inDialog || standalone ? "mt-0 md:mt-0" : undefined;

  if (request.isPending) return <SignInFormShimmer />;
  if (request.error)
    return (
      <InlineNotice onRetry={() => void request.refetch()}>
        {request.error.message}
      </InlineNotice>
    );
  const data = request.data;
  const busy =
    submit.isPending ||
    submitCode.isPending ||
    confirmSaved.isPending ||
    takeOver.isPending ||
    finish.isPending ||
    cancel.isPending;
  const failure =
    submitCode.error ??
    submit.error ??
    confirmSaved.error ??
    takeOver.error ??
    finish.error ??
    cancel.error;

  if (FINAL_SIGN_IN.includes(data.status))
    return (
      <div
        className="liquid-inset flex items-center gap-3 rounded-[var(--radius-lg)] p-4"
        data-status={data.status}
      >
        {data.status === "signed_in" ? (
          <IconCircleCheck
            aria-hidden="true"
            className="size-5 shrink-0 text-success"
            stroke={1.75}
          />
        ) : (
          <IconCircleX
            aria-hidden="true"
            className="size-5 shrink-0 text-muted-foreground"
            stroke={1.75}
          />
        )}
        <div className="min-w-0">
          <h2 className="font-medium text-sm">
            {data.status === "signed_in" ? "Signed in" : "Closed"}
          </h2>
          <p className="text-muted-foreground text-sm">
            {data.outcome ?? "This sign-in has ended."}
          </p>
        </div>
      </div>
    );

  if (data.status === "code_required")
    return (
      <PageSection
        className={section}
        title="Enter the verification code"
        description="The site sent a verification code. Enter it to finish signing in."
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const value = code.trim();
            if (!value) return;
            submitCode.mutate(
              { id: requestId, code: value },
              // Cleared whatever happened: a code is good once, and a wrong one is retyped.
              { onSettled: () => setCode("") },
            );
          }}
        >
          <label
            className="flex flex-col gap-1.5 font-medium text-sm"
            htmlFor={`${id}-code`}
          >
            Verification code
            <Input
              id={`${id}-code`}
              autoComplete="one-time-code"
              className="font-normal tabular-nums tracking-[0.2em]"
              inputMode="numeric"
              name="code"
              required
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          {failure || data.outcome ? (
            <InlineNotice>{failure?.message ?? data.outcome}</InlineNotice>
          ) : null}
          <div className="mt-1 flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => cancel.mutate(requestId)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => takeOver.mutate(requestId)}
            >
              <IconPointer />
              Take over to finish
            </Button>
            <Button size="sm" type="submit" disabled={busy || !code.trim()}>
              <IconShieldCheck />
              {submitCode.isPending ? "Checking…" : "Finish signing in"}
            </Button>
          </div>
        </form>
      </PageSection>
    );

  if (data.status === "taken_over")
    return (
      <PageSection
        className={section}
        title="Sign in by hand"
        description="Open the Bot's browser and sign in yourself. Then choose I've signed in and the Bot carries on."
      >
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => cancel.mutate(requestId)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="outline"
            render={
              <Link to="/bot" search={{ agent: data.botId, watch: true }} />
            }
          >
            Open the Bot's browser
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => finish.mutate(requestId)}
          >
            {finish.isPending ? "Finishing…" : "I've signed in"}
          </Button>
        </div>
        {failure ? (
          <InlineNotice className="mt-3">{failure.message}</InlineNotice>
        ) : null}
      </PageSection>
    );

  // In a dialog the sections stand straight in its body, which spaces them; on the page of its own,
  // in this stack.
  const Stack = standalone ? StandaloneStack : Fragment;
  return (
    <Stack>
      {data.outcome ? <InlineNotice>{data.outcome}</InlineNotice> : null}
      {data.savedLogins.length > 0 ? (
        <PageSection
          className={section}
          title="Use a saved login"
          description={`Pick one to use it for this sign-in to ${data.origin}.`}
        >
          <PageRows>
            {data.savedLogins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{login.username}</ItemTitle>
                    <ItemDescription>{data.origin}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        confirmSaved.mutate({
                          id: requestId,
                          loginId: login.id,
                        })
                      }
                    >
                      Confirm and sign in
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        className={section}
        title="Enter your login"
        description="This goes straight into the Bot's browser. The Bot only learns whether it worked."
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!password) return;
            submit.mutate(
              {
                id: requestId,
                input: {
                  ...(username ? { username } : {}),
                  password,
                  save,
                },
              },
              {
                // Cleared whatever happened: a failed attempt is retyped, never kept.
                onSettled: () => setPassword(""),
              },
            );
          }}
        >
          <label
            className="flex flex-col gap-1.5 font-medium text-sm"
            htmlFor={`${id}-username`}
          >
            Username or email
            <Input
              id={`${id}-username`}
              autoComplete="username"
              className="font-normal"
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label
            className="flex flex-col gap-1.5 font-medium text-sm"
            htmlFor={`${id}-password`}
          >
            Password
            <Input
              id={`${id}-password`}
              autoComplete="current-password"
              className="font-normal"
              name="password"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {data.passwordManager ? (
            <label
              className="flex min-h-9 w-fit items-center gap-2.5 text-sm"
              htmlFor={`${id}-save`}
            >
              <Checkbox
                id={`${id}-save`}
                checked={save}
                onCheckedChange={(checked) => setSave(checked === true)}
              />
              Save to Vault
            </label>
          ) : null}
          {failure ? <InlineNotice>{failure.message}</InlineNotice> : null}
          {/*
           * On its own page the one thing to do is a full-width button, with the two ways out
           * side by side under it. In a conversation's dialog the three stay a compact row.
           */}
          <div
            className={
              standalone
                ? "mt-2 grid grid-cols-2 gap-2"
                : "mt-1 flex flex-wrap justify-end gap-2"
            }
          >
            <Button
              className={standalone ? "order-2" : undefined}
              size={standalone ? "default" : "sm"}
              type="button"
              variant={standalone ? "secondary" : "ghost"}
              disabled={busy}
              onClick={() => cancel.mutate(requestId)}
            >
              Decline
            </Button>
            <Button
              className={standalone ? "order-3" : undefined}
              size={standalone ? "default" : "sm"}
              type="button"
              variant={standalone ? "secondary" : "outline"}
              disabled={busy}
              onClick={() => takeOver.mutate(requestId)}
            >
              <IconPointer />
              {standalone ? "Take over" : "Take over to sign in"}
            </Button>
            <Button
              className={standalone ? "order-1 col-span-2" : undefined}
              size={standalone ? "lg" : "sm"}
              type="submit"
              // Not greyed out for an empty password: the field is required and says so itself.
              disabled={busy}
            >
              <IconLock />
              {submit.isPending ? "Signing in…" : "Sign in"}
            </Button>
          </div>
        </form>
      </PageSection>
    </Stack>
  );
}

function StandaloneStack({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-6">{children}</div>;
}

/** The form's own shape while the request loads: a heading, two fields, the row of buttons. */
function SignInFormShimmer() {
  return (
    <Loading className="flex flex-col gap-3" label="Loading the sign-in">
      <ShimmerText h={14} w="38%" />
      <ShimmerText w="82%" />
      <ShimmerBar className="mt-2" h={36} radius={10} />
      <ShimmerBar h={36} radius={10} />
      <div className="mt-1 flex justify-end gap-2">
        <ShimmerBar h={32} round w={72} />
        <ShimmerBar h={32} round w={96} />
      </div>
    </Loading>
  );
}
