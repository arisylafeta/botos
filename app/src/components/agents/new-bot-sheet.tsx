import {
  DEFAULT_BOT_ENGINE,
  OPENBOT_HARNESS_NAME,
  reachedThroughMastra,
  summaryFor,
  WEB_HARNESSES,
} from "@openbot/shared/harnesses";
import {
  IconAlertTriangle,
  IconCheck,
  IconInfoCircle,
  IconLock,
  IconPlugConnected,
  IconUsers,
} from "@tabler/icons-react";
import {
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { CustomAgentCta } from "@/components/agents/custom-agent-cta";
import { HarnessMark, MarkPlate } from "@/components/agents/harness-mark";
import AgentOrb from "@/components/agents/orb/agent-orb";
import {
  InlineError,
  LIQUID_FOCUS,
  LIQUID_INSET,
} from "@/components/bots/liquid";
import { Loading, PrimaryButton, ShimmerBar } from "@/components/liquid";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { RoutinesAppHint } from "@/components/routines/routines-app-hint";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type AgentFormValues,
  agentFormSchema,
  agentInputFrom,
} from "@/lib/agents/form";
import {
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  isolatedExplained,
} from "@/lib/agents/isolation";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { testAgentConnection } from "@/lib/agents/queries";
import { CreateBotRequestHarness } from "@/lib/api/generated/model";
import { giveBotApp } from "@/lib/app-access/mutations";
import {
  type GiveableApp,
  giveableAppsQueryOptions,
} from "@/lib/app-access/queries";
import { appsQueryOptions } from "@/lib/apps/queries";
import { isComposing } from "@/lib/composing";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { type PluginServer, pluginKeys } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Where a new Bot is made: a wide sheet floating in from the right, so the roster it is being added
 * to stays in view behind it.
 *
 * New Bot details open first. Cancel, Escape and a click outside close the sheet.
 */
export function NewBotSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  /** The new Bot's id, so the caller can take the person to it. */
  onCreated: (agentId: string) => void;
}) {
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <SheetContent
        className={cn(
          "gap-0 overflow-hidden data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-2xl",
          // A float (L4): the 22px radius, a hairline and the float shadow, 8px in from the edges.
          "data-[variant=inset]:rounded-[22px] border-[color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:border-white/[0.07]",
          "shadow-[0_18px_48px_rgb(15_23_42/0.14)] dark:shadow-[0_24px_60px_rgb(0_0_0/0.45)]",
        )}
        showCloseButton={false}
        side="right"
        variant="inset"
      >
        {/* Inside the popup, so it unmounts on close and a reopened sheet starts empty. */}
        <NewBotFlow onCreated={onCreated} />
      </SheetContent>
    </Sheet>
  );
}

/**
 * Details come first; custom agents then choose a framework and verify their endpoint.
 * Advancing from the endpoint also tests it, so there is no separate Test action to forget.
 */
const STEPS = ["about", "runtime", "endpoint"] as const;
const CONNECTION_OPTIONS = [
  ...WEB_HARNESSES.filter((harness) => harness.id === "byo-url"),
  ...WEB_HARNESSES.filter((harness) => harness.id !== "byo-url"),
];
type Step = (typeof STEPS)[number];

/**
 * Where the Bot runs: on this deployment, or behind a framework somebody hosts.
 *
 * The framework is kept for its connection instructions and default role description, and sent with
 * the create. Every framework but Mastra is reached the same way, at an AG-UI address. A Mastra
 * server is reached through Mastra's own API, which the server picks from the framework sent.
 */
export type Runtime =
  | { kind: "builtin" }
  | { kind: "managed"; harness: string };

/**
 * The framework as the API names it, or undefined for "An agent you already run" (`byo-url`), which
 * names none. The API lists the same ids as the harness catalogue, and api/openapi-harnesses.test.ts
 * fails if the two drift apart.
 */
export function declaredFramework(
  id: string,
): CreateBotRequestHarness | undefined {
  const known: readonly string[] = Object.values(CreateBotRequestHarness);
  return id !== "" && known.includes(id)
    ? (id as CreateBotRequestHarness)
    : undefined;
}

/** Framework name used in default custom-agent instructions. */
function frameworkName(runtime: Runtime): string {
  if (runtime.kind === "builtin") return "Assistant";
  if (runtime.harness === "byo-url") return "AG-UI agent";
  const harness = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return harness ? harness.name : "AG-UI agent";
}

/**
 * The subtitle under a new Bot's name: what runs it. OpenBot itself for a Bot that runs here, the
 * framework for one picked from the list. Nothing for an agent somebody already runs, since OpenBot
 * cannot know what is behind its address.
 */
function poweredBy(runtime: Runtime): string {
  if (runtime.kind === "builtin") return `Powered by ${OPENBOT_HARNESS_NAME}`;
  if (runtime.harness === "byo-url") return "";
  const framework = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return framework ? `Powered by ${framework.name}` : "";
}

/**
 * The role description sent when the person wrote no custom instructions.
 *
 * The server requires one, and for a Bot that runs here it is more than a description: it is the
 * system prompt the Bot runs on. So that one gets a sentence it can actually act on. A Bot somebody
 * else runs takes its instructions from wherever it runs, and gets a plain line saying where.
 */
function defaultInstructions(name: string, runtime: Runtime): string {
  if (runtime.kind === "builtin") {
    return `You are ${name}. Help the people you work with on whatever they bring you, clearly and briefly.`;
  }
  return `Connected from ${frameworkName(runtime)}.`;
}

/**
 * The steps and everything answered in them, held above all three so going Back loses nothing.
 *
 * Every way forward — Continue, Create, or Enter in a field — is the form's submit. Create on the
 * last step makes the Bot. Back never validates; a half answer is fine to leave and come back to.
 *
 * The body is the one part of the sheet that scrolls, and it has to say so: a flex child with
 * `min-h-0` and no overflow of its own shrinks and paints over the footer instead.
 */
function NewBotFlow({ onCreated }: { onCreated: (agentId: string) => void }) {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const personal = capabilities?.edition === "personal";
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  /*
   * Assumed available while the answer loads, so the common deployment never sees the option flash
   * from disabled to enabled; the server refuses the create either way.
   */
  const builtInAvailable = capabilities?.builtInBots ?? true;
  /*
   * A computer of its own: whether this deployment can make one, and whether an administrator lets
   * this person ask. Unavailable until the deployment says otherwise, since promising a computer
   * that cannot be made is the worse mistake; allowed unless the switch says no, since the server
   * refuses a create without it either way.
   */
  const isolationAvailable = capabilities?.isolatedBots ?? false;
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const isolationAllowed = mine?.capabilities.isolatedComputers !== false;
  /** Shared with the person's own computer unless they tick it. */
  const [isolated, setIsolated] = useState(false);
  const [step, setStep] = useState<Step>("about");
  const [direction, setDirection] = useState(1);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string>();
  const [instructions, setInstructions] = useState("");
  /** Private until said otherwise: a Bot shown to everybody by accident is the worse mistake. */
  const [visibility, setVisibility] = useState<Visibility>("private");
  /** Run it here unless the person picks otherwise: the answer that needs nothing set up. */
  const [runtime, setRuntime] = useState<Runtime | null>({ kind: "builtin" });
  const custom = !builtInAvailable;
  const [endpoint, setEndpoint] = useState("");
  const [key, setKey] = useState("");
  /** Whether Continue was pressed on the address, which is when its error becomes worth showing. */
  const [tried, setTried] = useState(false);
  /** Continue on the address is dialling it, before anything is created. */
  const [checking, setChecking] = useState(false);
  /** Why the server could not reach the address on the last Continue, in its own words. */
  const [unreachable, setUnreachable] = useState<string>();
  /** The Bot just made, held for the moment the sheet spends saying so before it hands over. */
  const [createdId, setCreatedId] = useState<string>();
  /**
   * The person's own apps this Bot may use. Ticked unless the person unticks one: an app they
   * connected is one they already use, and a new Bot that cannot reach any of it is no use until
   * somebody finds the Bot page. Kept as what was UNticked so an app that loads late arrives ticked.
   */
  const giveable = useQuery(giveableAppsQueryOptions()).data ?? [];
  /*
   * In the personal edition there is nothing to pick: every Bot gets every tool of every app that is
   * turned on, at its first run (`withPersonalDefaults` in server/src/plugins/personal-defaults.ts),
   * and one Bot can't be left out of one. So the sheet lists every app that is turned on, the same
   * list Connections shows as on, and not only the ones this person could give.
   */
  const turnedOn = useQuery({
    ...appsQueryOptions(),
    enabled: personal,
  });
  const [leftOut, setLeftOut] = useState<Set<string>>(() => new Set());
  const reduceMotion = useReducedMotion();

  // A deployment with no Bot of its own cannot run one here, so nothing is chosen for the person.
  useEffect(() => {
    if (!builtInAvailable) {
      setRuntime((current) => (current?.kind === "builtin" ? null : current));
    }
  }, [builtInAvailable]);

  /*
   * Read through a ref so the timer below is not restarted by a caller that passes a fresh arrow on
   * every render; the hand-over should happen once, a fixed beat after the Bot exists.
   */
  const onCreatedRef = useRef(onCreated);
  useEffect(() => {
    onCreatedRef.current = onCreated;
  });
  useEffect(() => {
    if (!createdId) return;
    const timer = window.setTimeout(
      () => onCreatedRef.current(createdId),
      reduceMotion ? CREATED_BEAT_REDUCED_MS : CREATED_BEAT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [createdId, reduceMotion]);

  const named = name.trim() !== "";
  const endpointIssue =
    endpoint.trim() === ""
      ? "Enter your agent's address."
      : agentFormSchema.shape.endpoint.safeParse(endpoint).error?.issues[0]
          ?.message;
  const busy = checking || createAgent.isPending;
  const canContinue =
    !busy &&
    (step === "about"
      ? named && (custom || builtInAvailable)
      : step === "runtime"
        ? runtime?.kind === "managed"
        : endpointIssue === undefined || !tried);

  const go = (to: Step) => {
    setDirection(STEPS.indexOf(to) > STEPS.indexOf(step) ? 1 : -1);
    setTried(false);
    setUnreachable(undefined);
    createAgent.reset();
    setStep(to);
  };

  const create = async (chosen: Runtime) => {
    const managed = chosen.kind === "managed";
    /*
     * A Bot somebody runs names its framework; one that runs here names the engine new Bots run
     * on (`DEFAULT_BOT_ENGINE`). The server decides each run's engine from there.
     */
    const framework = declaredFramework(
      managed ? chosen.harness : DEFAULT_BOT_ENGINE,
    );
    const agent = await createAgent.mutateAsync({
      ...agentInputFrom({
        name: name.trim(),
        title: poweredBy(chosen),
        roleDescription:
          instructions.trim() || defaultInstructions(name.trim(), chosen),
        visibility: personal ? "private" : visibility,
        // A Bot that runs here has no address; whatever was typed on the way past stays behind.
        endpoint: managed ? endpoint.trim() : "",
        authValue: managed ? key : "",
        // Only what the box shows: a tick the person can no longer change is not sent.
        isolated:
          !personal && isolated && isolationAvailable && isolationAllowed,
      }),
      // The framework picked from the list, so the Bot is told what runs it, or the engine a Bot
      // that runs here is made on. None for an agent somebody already runs, since nobody said what
      // is behind its address.
      ...(framework ? { harness: framework } : {}),
    });
    /*
     * The ticked apps, given once the Bot exists. A refusal is not a failed create: the Bot is made,
     * and its page lists every app it could be given with a switch each. So each is tried, none
     * holds up the others, and none stops the hand-over.
     */
    await Promise.allSettled(
      giveable
        .filter((app) => !leftOut.has(app.key))
        .map((app) => giveBotApp({ agentId: agent.id, app: app.key })),
    );
    void queryClient.invalidateQueries({ queryKey: pluginKeys.all });
    setCreatedId(agent.id);
  };

  const advance = () => {
    if (step === "runtime" && runtime) {
      return go("endpoint");
    }
    if (step === "endpoint") return connect();
    if (step === "about")
      return custom ? go("runtime") : create({ kind: "builtin" });
  };

  /** Into the custom-agent steps, once the Bot has a name. */
  const toCustom = () => {
    const parsed = agentFormSchema.shape.name.safeParse(name);
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message);
      document.getElementById("new-bot-name")?.focus();
      return;
    }
    setNameError(undefined);
    go("runtime");
  };

  /** Back returns to the previous screen without resetting any answers. */
  const previous = (): Step => (step === "endpoint" ? "runtime" : "about");

  /** Verify the endpoint before creating a custom Bot. */
  const connect = async () => {
    const focusAddress = () =>
      // Focus would otherwise fall to the page while the button below is busy or disabled.
      document.getElementById("new-bot-endpoint")?.focus();
    if (endpointIssue) {
      setTried(true);
      focusAddress();
      return;
    }
    setUnreachable(undefined);
    /*
     * A Mastra server has no AG-UI route, so the AG-UI test could only fail against it. The create
     * names the framework and the server proves the address against Mastra's own API before it saves
     * anything. What it refused with is shown under the address, as a failed test is.
     */
    if (runtime?.kind === "managed" && reachedThroughMastra(runtime.harness)) {
      try {
        await create(runtime);
      } catch (error) {
        createAgent.reset();
        setUnreachable(
          error instanceof Error && error.message
            ? error.message
            : MASTRA_UNREACHABLE,
        );
        focusAddress();
      }
      return;
    }
    setChecking(true);
    const verdict = await testAgentConnection(endpoint.trim(), key).finally(
      () => setChecking(false),
    );
    if (!verdict.ok) {
      setUnreachable(verdict.reason);
      focusAddress();
      return;
    }
    if (runtime?.kind === "managed") await create(runtime);
  };

  if (createdId) {
    return (
      <MotionConfig reducedMotion="user">
        <SheetTitle className="sr-only">New Bot</SheetTitle>
        <CreatedView name={name.trim()} />
      </MotionConfig>
    );
  }

  const submit = () => {
    if (!canContinue) return;
    // The failure is shown from the mutation's own state; nothing more to do with it here.
    void Promise.resolve(advance()).catch(() => undefined);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      /*
       * Enter in a text field means Continue, handled here rather than left to the browser's
       * implicit submit, because the browser does not ask whether the Enter was a real one. The
       * Enter that confirms a character an input method is composing — Japanese, Chinese, Korean —
       * finishes a character, not the step; WebKit sends it as a submit-worthy Enter regardless.
       * A textarea keeps Enter for its line breaks, and the option buttons keep it for pressing.
       */
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          !(event.target instanceof HTMLInputElement)
        ) {
          return;
        }
        event.preventDefault();
        if (!isComposing(event)) submit();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {/* No rule above the footer: the body fades out into it over its own bottom padding. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-5 pt-5 pb-6 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)] sm:px-6 sm:pt-6">
        <MotionConfig reducedMotion="user">
          {/* Shares its layout id with the orb on the created view, so it travels there. */}
          <div className="flex items-center gap-3">
            <motion.div className="w-fit" layoutId={ORB_LAYOUT_ID}>
              <AgentOrb
                size="40px"
                state={busy ? "thinking" : named ? "listening" : "idle"}
              />
            </motion.div>
            <SheetTitle className="font-semibold text-lg tracking-[-0.01em]">
              New Bot
            </SheetTitle>
            {/* Only on the way through the custom-agent steps: a Bot that runs here is one step. */}
            {custom || step !== "about" ? (
              <StepMeter index={STEPS.indexOf(step)} total={STEPS.length} />
            ) : null}
          </div>

          <motion.div
            animate={{ opacity: 1, x: 0 }}
            className="mt-5"
            initial={{ opacity: 0, x: 24 * direction }}
            key={step}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            {step === "about" ? (
              <>
                <AboutStep
                  personal={personal}
                  apps={giveable}
                  turnedOn={turnedOn}
                  instructions={instructions}
                  leftOut={leftOut}
                  name={name}
                  nameError={nameError}
                  onApp={(app, used) =>
                    setLeftOut((current) => {
                      const next = new Set(current);
                      if (used) next.delete(app);
                      else next.add(app);
                      return next;
                    })
                  }
                  isolation={{
                    checked: isolated,
                    available: isolationAvailable,
                    allowed: isolationAllowed,
                    onChange: setIsolated,
                  }}
                  onInstructions={setInstructions}
                  onName={(value) => {
                    setName(value);
                    setNameError(undefined);
                  }}
                  onVisibility={setVisibility}
                  visibility={visibility}
                />
                {!builtInAvailable && (
                  <p
                    className={cn(
                      LIQUID_INSET,
                      "mt-5 text-pretty rounded-[12px] px-3 py-2.5 text-muted-foreground text-sm",
                    )}
                  >
                    An admin must enable built-in hosting before you can run a
                    Bot here.
                  </p>
                )}
              </>
            ) : step === "runtime" ? (
              <RuntimeStep
                onChoose={(chosen) => {
                  setRuntime(chosen);
                  go("endpoint");
                }}
              />
            ) : (
              <EndpointStep
                endpoint={endpoint}
                endpointError={tried ? endpointIssue : unreachable}
                harness={runtime?.kind === "managed" ? runtime.harness : null}
                onEndpoint={(value) => {
                  setEndpoint(value);
                  setTried(false);
                  setUnreachable(undefined);
                }}
                onKey={(value) => {
                  setKey(value);
                  setUnreachable(undefined);
                }}
                secret={key}
              />
            )}
          </motion.div>
        </MotionConfig>

        {step === "about" && builtInAvailable ? (
          <div className="mt-auto pt-8">
            <CustomAgentCta disabled={busy} onConnect={toCustom} />
          </div>
        ) : null}

        {createAgent.error ? (
          <p
            className="mt-4 flex items-start gap-2 rounded-[10px] bg-[color-mix(in_oklch,var(--destructive)_8%,transparent)] px-3 py-2.5 text-destructive text-sm"
            role="alert"
          >
            <IconAlertTriangle
              aria-hidden
              className="mt-0.5 size-4 shrink-0"
              stroke={1.75}
            />
            <span className="min-w-0 text-pretty">
              {createAgent.error.message}
            </span>
          </p>
        ) : null}
      </div>

      {/* Cancel or Back, then the sheet's one bold action, together on the right. */}
      <SheetFooter className="flex-row items-center justify-end gap-2 px-5 pt-2 pb-5 sm:px-6 sm:pb-6">
        {step === "about" ? (
          <SheetClose
            render={
              <Button
                className="h-10 rounded-full px-4 max-sm:h-11 max-sm:flex-1"
                size="lg"
                variant="outline"
              />
            }
          >
            Cancel
          </SheetClose>
        ) : (
          <Button
            className="h-10 rounded-full px-4 max-sm:h-11 max-sm:flex-1"
            disabled={busy}
            onClick={() => go(previous())}
            size="lg"
            type="button"
            variant={step === "runtime" ? "secondary" : "outline"}
          >
            Back
          </Button>
        )}
        {step !== "runtime" && (
          <PrimaryButton
            aria-busy={busy}
            className="shrink-0 font-medium max-sm:h-11 max-sm:flex-1"
            disabled={!canContinue}
            size="md"
            type="submit"
          >
            {checking
              ? "Checking…"
              : createAgent.isPending
                ? "Creating…"
                : step === "endpoint" || (step === "about" && !custom)
                  ? "Create Bot"
                  : "Continue"}
          </PrimaryButton>
        )}
      </SheetFooter>
    </form>
  );
}

/** Said when a Mastra create failed without a sentence of the server's own. */
export const MASTRA_UNREACHABLE =
  "Couldn't reach a Mastra server at that address.";

/** How long the created view holds before handing over to the new Bot's page. */
const CREATED_BEAT_MS = 1600;
/** Shorter with reduced motion: nothing is moving, so the pause is only long enough to read. */
const CREATED_BEAT_REDUCED_MS = 900;
const ORB_LAYOUT_ID = "new-bot-orb";

/**
 * The beat between the Bot existing and the person arriving at it.
 *
 * Without it the sheet vanished mid-press and a different page appeared, which read as the form
 * being lost rather than finished. The orb that has sat in the corner of every step travels to the
 * middle, grows, settles into its finished state with a check beside it, and the Bot is named as
 * ready. Then the caller closes the sheet and takes the person there.
 *
 * It is a status, announced once, with nothing to press: closing the sheet now leaves the Bot made
 * and on the roster, which is the same place the hand-over would have led.
 */
function CreatedView({ name }: { name: string }) {
  return (
    <div
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 text-center"
      role="status"
    >
      <div className="relative">
        <motion.div
          layoutId={ORB_LAYOUT_ID}
          transition={{ type: "spring", bounce: 0.25, duration: 0.7 }}
        >
          <AgentOrb size="88px" state="done" />
        </motion.div>
        <motion.span
          animate={{ opacity: 1, scale: 1 }}
          className="absolute -right-0.5 -bottom-0.5 flex size-7 items-center justify-center rounded-full bg-success text-background ring-3 ring-popover"
          initial={{ opacity: 0, scale: 0 }}
          transition={{
            delay: 0.45,
            type: "spring",
            bounce: 0.5,
            duration: 0.5,
          }}
        >
          <IconCheck aria-hidden className="size-4" stroke={2.5} />
        </motion.span>
      </div>
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        initial={{ opacity: 0, y: 8 }}
        transition={{ delay: 0.3, duration: 0.35, ease: "easeOut" }}
      >
        <h2 className="break-words font-semibold text-xl tracking-[-0.018em]">
          {name} is ready
        </h2>
        <p className="mt-1 text-muted-foreground text-sm">Taking you to it…</p>
      </motion.div>
    </div>
  );
}

type Visibility = AgentFormValues["visibility"];

/** The two ways a Bot can be seen, in the words the old wizard used for them. */
const VISIBILITY_OPTIONS: Array<{
  value: Visibility;
  title: string;
  description: string;
  icon: typeof IconLock;
}> = [
  {
    value: "private",
    title: "Private",
    description: "Only you can see it and talk to it.",
    icon: IconLock,
  },
  {
    value: "public",
    title: "Public",
    description: "Everyone in your company can find and use it.",
    icon: IconUsers,
  },
];

/**
 * Shared details for both hosting paths. Name is required; instructions are optional.
 * Visibility sits alongside the name because it does not need a separate screen.
 * Connected apps are selected initially and only shown when some can be granted.
 * In the personal edition the apps are listed, not picked: see {@link EveryAppList}.
 * These choices stay in the parent flow while navigating between screens.
 */
function AboutStep({
  personal,
  apps,
  turnedOn,
  leftOut,
  onApp,
  isolation,
  name,
  nameError,
  instructions,
  visibility,
  onName,
  onInstructions,
  onVisibility,
}: {
  name: string;
  nameError?: string;
  instructions: string;
  visibility: Visibility;
  onName: (value: string) => void;
  onInstructions: (value: string) => void;
  onVisibility: (value: Visibility) => void;
  apps: GiveableApp[];
  turnedOn: UseQueryResult<PluginServer[]>;
  leftOut: Set<string>;
  onApp: (app: string, used: boolean) => void;
  isolation: IsolationChoice;
  personal: boolean;
}) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="new-bot-name">Name</FieldLabel>
        <Input
          autoComplete="off"
          autoFocus
          id="new-bot-name"
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? "new-bot-name-error" : undefined}
          maxLength={80}
          onChange={(event) => onName(event.target.value)}
          placeholder="Expense Review"
          value={name}
        />
        {nameError && (
          <p
            id="new-bot-name-error"
            role="alert"
            className="text-destructive text-xs"
          >
            {nameError}
          </p>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor="new-bot-instructions">
          Instructions
          <span className="font-normal text-muted-foreground">Optional</span>
        </FieldLabel>
        <Textarea
          autoComplete="off"
          id="new-bot-instructions"
          maxLength={1000}
          onChange={(event) => onInstructions(event.target.value)}
          placeholder="Review receipts, categorize expenses, and prepare reimbursement reports."
          rows={5}
          value={instructions}
        />
      </Field>
      {personal ? null : (
        <>
          <FieldSet>
            <FieldLegend variant="label">Who can see it</FieldLegend>
            <div className="grid gap-2 sm:grid-cols-2">
              {VISIBILITY_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    aria-pressed={visibility === option.value}
                    className={OPTION_CLASSES}
                    key={option.value}
                    onClick={() => onVisibility(option.value)}
                    type="button"
                  >
                    <span aria-hidden className={OPTION_ICON}>
                      <Icon className="size-4" stroke={1.75} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-sm">
                        {option.title}
                      </span>
                      <span className="block text-pretty text-muted-foreground text-sm sm:text-xs">
                        {option.description}
                      </span>
                    </span>
                    {/* Always there, drawn only on the chosen one, so choosing never moves the text. */}
                    <IconCheck
                      aria-hidden
                      className="size-4 shrink-0 opacity-0 transition-opacity duration-150 group-aria-pressed/option:opacity-100 motion-reduce:transition-none"
                      stroke={2}
                    />
                  </button>
                );
              })}
            </div>
          </FieldSet>
          <IsolatedOption isPublic={visibility === "public"} {...isolation} />
        </>
      )}
      {personal ? (
        <EveryAppList turnedOn={turnedOn} />
      ) : apps.length > 0 ? (
        <FieldSet>
          <FieldLegend variant="label">Apps it can use</FieldLegend>
          <FieldDescription>
            It always uses the account of whoever is asking.
          </FieldDescription>
          <div className="grid gap-2 sm:grid-cols-2">
            {apps.map((app) => (
              // The tile holds the label, and beside Routines an example and a link the box's name
              // must not take in, so they sit outside the label.
              <div
                className={cn(APP_TILE, "sm:pr-3", {
                  "sm:col-span-2": app.key === ALWAYS_ON_APP,
                })}
                key={app.key}
              >
                <label
                  className="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 py-2.5 sm:pr-0"
                  htmlFor={`new-bot-app-${app.key}`}
                >
                  <Checkbox
                    checked={!leftOut.has(app.key)}
                    id={`new-bot-app-${app.key}`}
                    onCheckedChange={(checked) =>
                      onApp(app.key, checked === true)
                    }
                  />
                  <PluginLogo logo={app.logo} />
                  <span
                    className="min-w-0 truncate font-medium"
                    title={app.displayName}
                  >
                    {app.displayName}
                  </span>
                </label>
                {app.key === ALWAYS_ON_APP ? (
                  <span className={APP_HINT}>
                    <RoutinesAppHint />
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </FieldSet>
      ) : null}
    </FieldGroup>
  );
}

/**
 * The personal edition's apps: every app that is turned on, by name, with nothing to tick. A new Bot
 * gets all of them, as every Bot has, and turning one off in Connections takes it from every Bot
 * (`EVERY_BOT_REFUSAL` in server/src/plugins/personal-defaults.ts). A box to untick would promise a
 * choice the server doesn't offer.
 */
function EveryAppList({
  turnedOn,
}: {
  turnedOn: UseQueryResult<PluginServer[]>;
}) {
  const servers = turnedOn.data ?? [];
  return (
    <FieldSet>
      <FieldLegend variant="label">Apps it can use</FieldLegend>
      <FieldDescription>
        Every Bot can use every app you turn on in Connections.
      </FieldDescription>
      {turnedOn.isPending ? (
        <Loading label="Loading your apps">
          <span className="grid gap-2 sm:grid-cols-2">
            <ShimmerBar h={48} radius={10} />
            <ShimmerBar h={48} radius={10} />
          </span>
        </Loading>
      ) : turnedOn.error ? (
        <InlineError
          className="mt-0"
          onRetry={() => void turnedOn.refetch()}
          retrying={turnedOn.isFetching}
        >
          Couldn't load your apps.
        </InlineError>
      ) : servers.length > 0 ? (
        <ul aria-label="Apps it can use" className="grid gap-2 sm:grid-cols-2">
          {servers.map((server) => (
            <li
              className={cn(APP_TILE, "sm:pr-3", {
                "sm:col-span-2": server.id === ALWAYS_ON_APP,
              })}
              key={server.id}
            >
              <span className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 py-2.5 sm:pr-0">
                <PluginLogo logo={server.logo} />
                <span
                  className="min-w-0 truncate font-medium"
                  title={server.title}
                >
                  {server.title}
                </span>
              </span>
              {server.id === ALWAYS_ON_APP ? (
                <span className={APP_HINT}>
                  <RoutinesAppHint />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </FieldSet>
  );
}

/** The Isolated box's state and what decides whether it can be ticked. */
type IsolationChoice = {
  checked: boolean;
  /** Whether this deployment can make a computer for one Bot. */
  available: boolean;
  /** Whether an administrator lets this person ask for one ("Isolated Bots"). */
  allowed: boolean;
  onChange: (checked: boolean) => void;
};

/**
 * A computer of its own, asked where the Bot is made.
 *
 * One tick rather than a choice of two, because sharing the person's computer is the answer that
 * needs nothing and costs nothing more; Isolated is the exception somebody opts into. What it means
 * is in the tooltip beside it, and for a public Bot that includes who else ends up on that computer.
 *
 * NEVER HIDDEN. Where it cannot be ticked it is drawn disabled with the reason in place of its
 * summary, so somebody who heard about Isolated Bots finds out here why they cannot have one rather
 * than wondering where it went.
 *
 * A label for the word only, not the whole tile, so the tooltip's button beside it does not tick the
 * box when pressed.
 */
function IsolatedOption({
  checked,
  available,
  allowed,
  isPublic,
  onChange,
}: IsolationChoice & { isPublic: boolean }) {
  const reason = !available
    ? ISOLATION_UNAVAILABLE
    : !allowed
      ? ISOLATION_NOT_ALLOWED
      : null;
  return (
    <FieldSet>
      <FieldLegend variant="label">Its computer</FieldLegend>
      <div
        className={cn(
          LIQUID_INSET,
          "flex items-start gap-3 rounded-[12px] p-3",
        )}
      >
        <Checkbox
          aria-describedby="new-bot-isolated-summary"
          checked={checked && reason === null}
          className="mt-0.5"
          disabled={reason !== null}
          id="new-bot-isolated"
          onCheckedChange={(next) => onChange(next === true)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <label
              className={cn(
                "font-medium text-sm",
                reason === null ? "cursor-pointer" : "opacity-50",
              )}
              htmlFor="new-bot-isolated"
            >
              Isolated
            </label>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label="What Isolated means"
                    className="text-muted-foreground"
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <IconInfoCircle className="size-3.5" stroke={1.75} />
                  </Button>
                }
              />
              <TooltipContent className="block text-pretty">
                {isolatedExplained(isPublic)}
              </TooltipContent>
            </Tooltip>
          </div>
          <p
            className="text-pretty text-muted-foreground text-sm sm:text-xs"
            id="new-bot-isolated-summary"
          >
            {reason ?? "A computer of its own, instead of sharing yours."}
          </p>
        </div>
      </div>
    </FieldSet>
  );
}

/**
 * Filled rather than outlined, so the list reads as a set of things to pick and not as a stack of
 * cards. An inset tile: it fills on hover, gives a little on press, and the chosen one takes the
 * selection fill, a ring in the accent and a check. The ring is drawn inside the tile, so choosing
 * one never shifts the rows.
 */
export const OPTION_CLASSES = cn(
  LIQUID_INSET,
  LIQUID_FOCUS,
  "group/option flex w-full items-center gap-3 rounded-[12px] p-3 text-left",
  "transition-[background-color,transform] duration-150 ease-out motion-reduce:transition-none",
  "hover:bg-foreground/[0.06] active:scale-[0.99] active:bg-foreground/[0.08] motion-reduce:active:scale-100",
  "dark:hover:bg-foreground/[0.08] dark:active:bg-foreground/[0.1]",
  "disabled:pointer-events-none disabled:opacity-50",
  "aria-pressed:bg-sidebar-accent aria-pressed:ring-[1.5px] aria-pressed:ring-[color-mix(in_oklch,var(--ring)_60%,transparent)] aria-pressed:ring-inset",
  "aria-pressed:hover:bg-sidebar-accent dark:aria-pressed:bg-sidebar-accent dark:aria-pressed:hover:bg-sidebar-accent",
);

/** The 32px tile an option's icon sits in: quiet until its option is the chosen one. */
const OPTION_ICON =
  "grid size-8 shrink-0 place-items-center rounded-[8px] bg-foreground/[0.05] text-muted-foreground transition-colors duration-150 group-aria-pressed/option:bg-background/70 group-aria-pressed/option:text-foreground dark:bg-foreground/[0.07] dark:group-aria-pressed/option:bg-foreground/[0.1]";

/**
 * An app in the list: a 10px inset tile. On a phone a hint beside the name (Routines) drops to its
 * own line under it, where there is room for the whole of it.
 */
const APP_TILE = cn(
  LIQUID_INSET,
  "flex min-w-0 flex-col rounded-[10px] text-sm sm:flex-row sm:items-center sm:gap-3",
);
const APP_HINT =
  "flex min-w-0 max-sm:px-3 max-sm:pb-3 sm:ml-auto max-sm:[&>span]:ml-0 max-sm:[&>span]:w-full max-sm:[&>span]:justify-between";

/** Where the person is in the custom-agent steps: "2 of 3", and a dot each. */
function StepMeter({ index, total }: { index: number; total: number }) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground text-xs tabular-nums">
      <span>
        <span className="sr-only">Step </span>
        {index + 1} of {total}
      </span>
      <span aria-hidden className="flex items-center gap-1">
        {Array.from({ length: total }, (_, dot) => (
          <span
            className={cn(
              "h-1.5 rounded-full transition-colors duration-200 motion-reduce:transition-none",
              dot === index ? "w-4 bg-foreground" : "w-1.5 bg-foreground/15",
            )}
            // biome-ignore lint/suspicious/noArrayIndexKey: the dots have no identity but their place.
            key={dot}
          />
        ))}
      </span>
    </span>
  );
}

/**
 * Choose a custom framework and advance immediately to its connection settings.
 * The heading receives focus on arrival so keyboard and screen-reader users land on the
 * new question rather than the control on the previous screen. The sheet body scrolls;
 * an inner scroller would give this list a second scrollbar.
 */
export function RuntimeStep({
  onChoose,
}: {
  onChoose: (runtime: Runtime) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2
          className="break-words font-semibold text-base tracking-[-0.01em] outline-none"
          ref={heading}
          tabIndex={-1}
        >
          Connect a custom agent
        </h2>
        <p className="mt-1 text-pretty text-muted-foreground text-sm">
          Pick what your agent is built with.
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {CONNECTION_OPTIONS.map((harness) => (
          <button
            className={cn(
              OPTION_CLASSES,
              // The one that fits any agent leads the list, across both columns.
              harness.id === "byo-url" && "sm:col-span-2",
            )}
            key={harness.id}
            onClick={() => onChoose({ kind: "managed", harness: harness.id })}
            type="button"
          >
            {/* Its own mark on a plate, or the plug where the brand has none. */}
            <MarkPlate
              fallback={
                <span aria-hidden className={OPTION_ICON}>
                  <IconPlugConnected className="size-4" stroke={1.75} />
                </span>
              }
              id={harness.mark}
              name={harness.name}
            />
            <span className="min-w-0">
              <span className="block font-medium text-sm">{harness.name}</span>
              <span className="block text-pretty text-muted-foreground text-sm sm:text-xs">
                {summaryFor(harness)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The address of an agent somebody else runs, and the key it sits behind if it has one.
 *
 * The framework picked on the step before is named at the top so the person can see what they are
 * connecting. Nothing below differs by framework but Mastra's: every other one is an AG-UI address,
 * and a Mastra one is the address of the Mastra server itself, so its example and its hint say so.
 *
 * The address takes focus on arrival rather than the heading, as the name does on the first step: it
 * is the one thing this step asks for, and its label says what it is.
 *
 * Whether it answers is checked when Continue is pressed, by the server rather than the browser,
 * because the server is what will dial it on every run. An agent on this machine has to be reachable
 * from there, which is the one thing the browser cannot tell. Why it could not be reached arrives as
 * this field's error.
 */
export function EndpointStep({
  harness,
  endpoint,
  secret,
  endpointError,
  onEndpoint,
  onKey,
}: {
  harness: string | null;
  endpoint: string;
  secret: string;
  endpointError?: string;
  onEndpoint: (value: string) => void;
  onKey: (value: string) => void;
}) {
  const chosen = WEB_HARNESSES.find((entry) => entry.id === harness);
  const mastra = reachedThroughMastra(harness);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-3">
        {chosen ? (
          <span
            className={cn(
              LIQUID_INSET,
              "inline-flex h-7 items-center gap-2 rounded-full pr-3 pl-2 font-medium text-sm",
            )}
          >
            {chosen.mark ? (
              <HarnessMark
                className="size-4"
                id={chosen.mark}
                name={chosen.name}
              />
            ) : (
              <IconPlugConnected
                aria-hidden
                className="size-4 text-muted-foreground"
                stroke={1.75}
              />
            )}
            {chosen.name}
          </span>
        ) : null}
        <h2 className="break-words font-semibold text-base tracking-[-0.01em]">
          Where can it be reached?
        </h2>
      </div>

      <FieldGroup>
        <Field data-invalid={endpointError ? true : undefined}>
          <FieldLabel htmlFor="new-bot-endpoint">Agent address</FieldLabel>
          <Input
            aria-invalid={endpointError ? true : undefined}
            autoComplete="off"
            autoFocus
            id="new-bot-endpoint"
            inputMode="url"
            onChange={(event) => onEndpoint(event.target.value)}
            placeholder={
              mastra
                ? "https://your-mastra-server.example.com"
                : "https://your-agent.example.com/ag-ui"
            }
            value={endpoint}
          />
          {endpointError ? (
            <FieldError
              className="text-pretty"
              errors={[{ message: endpointError }]}
            />
          ) : mastra ? (
            <FieldDescription>
              Give the address of your Mastra server. It needs to run one agent,
              and OpenBot's server has to be able to reach it.
            </FieldDescription>
          ) : (
            <FieldDescription>
              Any agent that speaks AG-UI works. OpenBot connects to it, so it
              has to be reachable from OpenBot's server.
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="new-bot-key">
            Key
            <span className="font-normal text-muted-foreground">Optional</span>
          </FieldLabel>
          <Input
            autoComplete="off"
            id="new-bot-key"
            onChange={(event) => onKey(event.target.value)}
            placeholder="Bearer …"
            type="password"
            value={secret}
          />
          <FieldDescription>
            Sent as an{" "}
            <code
              className={cn(
                LIQUID_INSET,
                "rounded-[6px] px-1 py-0.5 font-mono",
              )}
            >
              Authorization
            </code>{" "}
            header with every request, and stored encrypted.
          </FieldDescription>
        </Field>
      </FieldGroup>
    </div>
  );
}
