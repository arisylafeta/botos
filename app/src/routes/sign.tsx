import { IconChevronDown, IconMail } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { SignInStage } from "@/components/auth/sign-in-stage";
import { PrimaryButton } from "@/components/liquid";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import { resumeUrlFor, verifierPathFor } from "@/lib/auth/resume";
import { useDismissBootShell } from "@/lib/boot-shell";
import { appConfig } from "@/lib/generated/application-config";
import { searchText, searchTextEntry } from "@/lib/search-text";
import {
  type AuthProviderId,
  authProvidersQueryOptions,
  type SignInOptions,
  signedInUser,
} from "../lib/auth/queries";

/*
 * The pane rises first (`.liquid-enter`), then what is in it follows, one row after another. Short
 * and small: the screen is a door, not a show.
 */
const ENTRANCE = { duration: 0.32, ease: [0.22, 1, 0.36, 1] } as const;
const ENTRANCE_DELAY_SECONDS = 0.08;
const ENTRANCE_STAGGER_SECONDS = 0.05;
const ENTRANCE_OFFSET = "translateY(6px)";

/**
 * What `?preview=1` shows when the deployment has no providers to show: development only, so the
 * screen can be looked at (and screenshotted) on a single-user dev stack that has nothing set up.
 */
const PREVIEW_OPTIONS: SignInOptions = {
  providers: ["google", "microsoft"],
  sso: true,
  ssoRequired: false,
};

export const Route = createFileRoute("/sign")({
  /*
   * `?flow_id=` is the handle a brokered authorization arrived with, sent here when its session had
   * lapsed. It is a value to carry back, never a place to go: see `resumeUrlFor`.
   *
   * READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO, which is what `searchText` is for: a handle
   * made of digits arrives here as a number and a JSON-shaped one as an object, so a `typeof`
   * guard would drop the correlation for whichever handles the vendor's generator happens to emit
   * — working in testing and losing the return leg's binding in production.
   *
   * The key is omitted rather than set to undefined, for the reason the connected-accounts screen
   * gives for `?connected=`: present-but-undefined makes `search` a required prop on every Link to
   * this route, which is a lot of ripple for a parameter only the verifier sets.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { flow_id?: string; preview?: true } => ({
    ...searchTextEntry("flow_id", search.flow_id),
    /*
     * `?preview=1` keeps a signed-in developer on this screen instead of sending them home, and
     * fills in sample providers when there are none. `import.meta.env.DEV` is replaced with `false`
     * in a production build, so there the parameter is dropped here and nothing below sees it.
     */
    ...(import.meta.env.DEV &&
    ["1", "true"].includes(searchText(search.preview) ?? "")
      ? { preview: true as const }
      : {}),
  }),
  beforeLoad: async ({ context, search }) => {
    if (import.meta.env.DEV && search.preview) {
      // A dev stack with no API up still previews: the screen falls back to the sample options.
      await context.queryClient
        .ensureQueryData(authProvidersQueryOptions())
        .catch(() => undefined);
      return;
    }
    const user = await signedInUser(context.queryClient);
    if (user) {
      /*
       * Signed in already, so the handle has nowhere to be lost between here and the verifier.
       *
       * `href` rather than `to` because the verifier is an API path, not a router route — and
       * `reloadDocument` because of what follows from that. A redirect the router is left to
       * handle is a navigation INSIDE the app: it resolves the href against the route tree, finds
       * nothing (there is no route for `/api/…`, and there cannot be — the verifier is served by
       * the server, not this build), and `__root.tsx` sends an address it does not know home. The
       * person who was part-way through connecting an app would be dropped on the home screen with
       * the authorization they started abandoned and nothing said about it, because no request for
       * the verifier was ever made. `reloadDocument` makes this a document navigation, which is
       * the only kind that leaves the app and therefore the only kind that arrives.
       */
      const verifier = verifierPathFor(search.flow_id);
      throw verifier
        ? redirect({ href: verifier, reloadDocument: true })
        : redirect({ to: "/" });
    }
    // Loaded here so the screen paints with its buttons rather than painting empty and then
    // growing them, which reads as "no providers" for exactly as long as the request takes.
    await context.queryClient.ensureQueryData(authProvidersQueryOptions());
  },
  component: SignScreen,
});

function SignScreen() {
  useDismissBootShell();
  const { flow_id: flowId, preview } = Route.useSearch();
  // Which provider is being opened, rather than whether one is: with three buttons, a single
  // boolean would put "Opening…" on all of them.
  const [opening, setOpening] = useState<AuthProviderId | "sso" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: loadedOptions } = useQuery(authProvidersQueryOptions());
  const options =
    import.meta.env.DEV && preview && !loadedOptions?.providers.length
      ? PREVIEW_OPTIONS
      : loadedOptions;
  const providers = options?.providers ?? [];
  const [email, setEmail] = useState("");
  const [emailProblem, setEmailProblem] = useState<string | null>(null);
  const emailId = useId();

  /**
   * Sign in through whichever identity provider covers this address.
   *
   * No password is asked for and none is checked here: only the part after the @ is used, to decide
   * which registered provider to hand somebody to.
   */
  async function handleDomainSignIn(submission: React.FormEvent) {
    submission.preventDefault();
    setError(null);
    setOpening("sso");

    try {
      await signInWithEmailDomain(
        email,
        undefined,
        resumeUrlFor(window.location.origin, flowId),
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "No company sign-in is set up for that address.",
      );
      setOpening(null);
    }
  }

  async function handleSignIn(provider: AuthProviderId) {
    setError(null);
    setOpening(provider);

    try {
      await signInWith(
        provider,
        undefined,
        resumeUrlFor(window.location.origin, flowId),
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : `Couldn't open ${providerName(provider)} sign-in. Try again.`,
      );
      setOpening(null);
    }
  }

  const providerButtons = (
    <div className="flex flex-col gap-2">
      {providers.map((provider) => {
        const label =
          opening === provider
            ? `Opening ${providerName(provider)}…`
            : `Continue with ${providerName(provider)}`;
        /*
         * Every provider gets the same button, and never the app's dark primary. Google's
         * guidelines require their button be at least as prominent as any other provider's, so
         * making one the loud one would break that for the others. The same size and weight
         * throughout is also the honest presentation: a deployment that configured three has
         * three, and none of them is the recommended one.
         *
         * CSS glass, not the kit's canvas button: anything pressed is CSS glass (must-close 14).
         * The kit's ran sign-in at 7.5 frames a second with dozens of long tasks on the software
         * renderer (docs/liquid-ui/reviews/E-round-4.md).
         */
        return (
          <Button
            className="h-12 w-full gap-2.5 rounded-full font-semibold text-[15px]"
            disabled={opening !== null}
            key={provider}
            onClick={() => handleSignIn(provider)}
            variant="secondary"
          >
            <ProviderLogo provider={provider} />
            {label}
          </Button>
        );
      })}
    </div>
  );

  const prefersReducedMotion = useReducedMotion();
  const hidden = {
    opacity: 0,
    ...(prefersReducedMotion ? {} : { transform: ENTRANCE_OFFSET }),
  };
  const shown = {
    opacity: 1,
    ...(prefersReducedMotion ? {} : { transform: "translateY(0px)" }),
  };

  return (
    <SignInStage
      description={
        options?.ssoRequired
          ? "Your organization requires you to sign in with your company account."
          : undefined
      }
      title={`Sign in to ${appConfig.brand.productName}`}
    >
      <motion.div
        animate="shown"
        className="flex w-full flex-col"
        initial="hidden"
        variants={{
          hidden: {},
          shown: {
            transition: {
              delayChildren: ENTRANCE_DELAY_SECONDS,
              staggerChildren: ENTRANCE_STAGGER_SECONDS,
            },
          },
        }}
      >
        {providers.length > 0 && !options?.ssoRequired ? (
          <motion.div transition={ENTRANCE} variants={{ hidden, shown }}>
            {providerButtons}
          </motion.div>
        ) : options?.sso || options?.ssoRequired ? null : (
          <InlineNotice tone="info">
            Sign-in isn't set up yet. An admin has to set it up first.
          </InlineNotice>
        )}
        {/*
         * The way in for a company that runs its own identity provider.
         *
         * Below the buttons, because a deployment with both has more people arriving through the
         * buttons: the registered providers are for the companies whose IdP was added by hand.
         */}
        {options?.sso ? (
          <motion.form
            className="flex flex-col gap-2"
            onSubmit={handleDomainSignIn}
            transition={ENTRANCE}
            variants={{ hidden, shown }}
          >
            {providers.length > 0 && !options?.ssoRequired ? (
              // A soft split that stops short of both edges, never a rule across the pane.
              <div
                aria-hidden="true"
                className="my-3 flex items-center gap-3 px-3 text-muted-foreground text-xs"
              >
                <span className="h-px flex-1 bg-hairline" />
                or
                <span className="h-px flex-1 bg-hairline" />
              </div>
            ) : null}
            {/*
             * A plain field, not the kit's glass one: a glass control redraws as it is typed
             * into, and this is the one place on the page somebody types. The buttons around it
             * are the glass.
             */}
            <div className="flex flex-col gap-2">
              <label className="sr-only" htmlFor={emailId}>
                Work email
              </label>
              <div className="relative">
                <IconMail
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted-foreground"
                  stroke={1.75}
                />
                <Input
                  aria-describedby={
                    emailProblem ? `${emailId}-problem` : undefined
                  }
                  aria-invalid={emailProblem ? true : undefined}
                  autoComplete="email"
                  className="h-12 rounded-full pr-4 pl-11 text-base md:h-12 md:text-base"
                  id={emailId}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setEmailProblem(null);
                  }}
                  // The browser's own bubble is replaced by a sentence under the field.
                  onInvalid={(event) => {
                    event.preventDefault();
                    setEmailProblem(
                      event.currentTarget.validity.valueMissing
                        ? "Enter your work email."
                        : "Enter a valid email address.",
                    );
                  }}
                  placeholder="you@company.com"
                  required
                  type="email"
                  value={email}
                />
              </div>
              {/*
               * The line is always there, empty until the field has a problem, so the pane does
               * not grow (and, centred, rise) when the sentence arrives.
               */}
              <p
                className="-my-1 min-h-5 px-4 text-destructive text-sm"
                id={`${emailId}-problem`}
                role="alert"
              >
                {emailProblem ? (
                  <span className="liquid-fade-in">{emailProblem}</span>
                ) : null}
              </p>
              <PrimaryButton
                className="w-full"
                // Never greyed out for an empty field: pressing it says what is missing, under the field.
                disabled={opening !== null}
                size="lg"
                type="submit"
              >
                {opening === "sso"
                  ? "Opening…"
                  : "Continue with your company account"}
              </PrimaryButton>
            </div>
          </motion.form>
        ) : null}
        {/* The administrators' audited break-glass while SSO is required; everybody else is refused. */}
        {options?.ssoRequired && providers.length > 0 ? (
          <motion.details
            className="group mt-4 text-sm"
            transition={ENTRANCE}
            variants={{ hidden, shown }}
          >
            <summary className="liquid-focus mx-auto flex w-fit cursor-pointer list-none items-center gap-1 rounded-full px-3 py-1.5 text-muted-foreground transition-colors duration-fast hover:bg-surface-hover hover:text-foreground [&::-webkit-details-marker]:hidden">
              Admin sign-in
              <IconChevronDown
                aria-hidden="true"
                className="size-3.5 transition-transform duration-base ease-out group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <div className="mt-3">{providerButtons}</div>
          </motion.details>
        ) : null}
        {error ? <InlineNotice className="mt-4">{error}</InlineNotice> : null}
      </motion.div>
    </SignInStage>
  );
}
