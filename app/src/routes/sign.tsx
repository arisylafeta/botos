import { IconChevronDown, IconMail } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";
import { AuthShell } from "@/components/auth/auth-shell";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { GlassButton } from "@/components/liquid-glass";
import { InlineNotice, useThemeKey } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import { resumeUrlFor, verifierPathFor } from "@/lib/auth/resume";
import { appConfig } from "@/lib/generated/application-config";
import { searchTextEntry } from "@/lib/search-text";
import {
  type AuthProviderId,
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "../lib/auth/queries";

/*
 * The pane rises first (`.liquid-enter`), then what is in it follows, one row after another. Short
 * and small: the screen is a door, not a show.
 */
const ENTRANCE = { duration: 0.32, ease: [0.22, 1, 0.36, 1] } as const;
const ENTRANCE_DELAY_SECONDS = 0.08;
const ENTRANCE_STAGGER_SECONDS = 0.05;
const ENTRANCE_OFFSET = "translateY(6px)";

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
  validateSearch: (search: Record<string, unknown>): { flow_id?: string } =>
    searchTextEntry("flow_id", search.flow_id),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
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
  const { flow_id: flowId } = Route.useSearch();
  // Which provider is being opened, rather than whether one is: with three buttons, a single
  // boolean would put "Opening…" on all of them.
  const [opening, setOpening] = useState<AuthProviderId | "sso" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: options } = useQuery(authProvidersQueryOptions());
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

  const theme = useThemeKey();
  // At most two, and no company form beside them.
  const glassProviders = !options?.sso && providers.length <= 2;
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
         * GLASS ONLY WHERE THEY ARE THE PAGE'S ONLY BUTTONS. Beside the company form, its submit
         * is the one glass control and these are plain capsules of the same height: four glass
         * buttons at once ran at 2 frames a second where one runs at 30 (software rendering,
         * docs/liquid-ui/reviews/E-round-4.md), and PLAN §2 gives a view one glass primary.
         */
        return glassProviders ? (
          <GlassButton
            // Tinted with the card's own fill: clear glass over the calm pane has nothing to
            // bend and reads as a grey slab (a black one in the dark theme).
            className="w-full bg-card text-card-foreground"
            disabled={opening !== null}
            icon={<ProviderLogo provider={provider} />}
            iconPosition="start"
            key={`${provider}-${theme}`}
            material="tinted"
            onClick={() => handleSignIn(provider)}
            size="lg"
          >
            {label}
          </GlassButton>
        ) : (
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
    <AuthShell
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
              {emailProblem ? (
                <p
                  className="liquid-fade-in px-4 text-destructive text-sm"
                  id={`${emailId}-problem`}
                  role="alert"
                >
                  {emailProblem}
                </p>
              ) : null}
              <GlassButton
                className="w-full bg-primary text-primary-foreground"
                // Never greyed out for an empty field: pressing it says what is missing, under the field.
                disabled={opening !== null}
                key={theme}
                material="tinted"
                size="lg"
                type="submit"
              >
                {opening === "sso"
                  ? "Opening…"
                  : "Continue with your company account"}
              </GlassButton>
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
    </AuthShell>
  );
}
