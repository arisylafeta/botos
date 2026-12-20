import {
  DEFAULT_BOT_ENGINE,
  OPENBOT_HARNESS_NAME,
  reachedThroughMastra,
  summaryFor,
  WEB_HARNESSES,
} from "@openbot/shared/harnesses";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconCalendarWeek,
  IconCheck,
  IconCube,
  IconInfoCircle,
  IconMessageCircleCheck,
  IconPencil,
  IconPlugConnected,
  IconPlus,
  IconSunrise,
} from "@tabler/icons-react";
import {
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BotAvatar } from "botos-avatars";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { BotAvatarDesigner } from "@/components/agents/bot-avatar-designer";
import { CustomAgentCta } from "@/components/agents/custom-agent-cta";
import { HarnessMark, MarkPlate } from "@/components/agents/harness-mark";
import {
  InlineError,
  LIQUID_FOCUS,
  LIQUID_INSET,
} from "@/components/bots/liquid";
import { AppIcon } from "@/components/connections/app-icon";
import {
  Loading,
  PrimaryButton,
  SegmentedTabs,
  ShimmerBar,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useGlassTheme } from "@/hooks/use-glass-theme";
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
import { markFor } from "@/lib/marks";
import {
  type ModelCatalogue,
  type ModelOption,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { type PluginServer, pluginKeys } from "@/lib/plugins/queries";
import {
  browserTimeZone,
  clockTime,
  cronFrom,
  NEW_CONVERSATION,
  ROUTINE_FORM_DEFAULTS,
  type Schedule,
} from "@/lib/routines/form";
import { createFromPlanMutationOptions } from "@/lib/routines/mutations";
import {
  type BotAvatarDesign,
  DEFAULT_BOT_AVATAR_DESIGN,
  saveBotAvatarStyle,
} from "@/lib/settings/bot-avatars";
import { saveBotModel } from "@/lib/settings/bot-models";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Where a new Bot is made: a sheet floating in from the right, so the roster it is being added to
 * stays in view behind it.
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
          "gap-0 overflow-hidden bg-sidebar! data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-[560px]",
          // A float (L4): the 22px radius, a hairline and the float shadow, 8px in from the edges.
          "data-[variant=inset]:rounded-[22px] border-[color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:border-white/[0.07]",
          "shadow-[0_18px_48px_rgb(15_23_42/0.14)] dark:shadow-[0_24px_60px_rgb(0_0_0/0.45)]",
        )}
        showCloseButton={false}
        side="right"
        variant="inset"
      >
        {/* Inside the popup, so it unmounts on close and a reopened sheet starts empty. */}
        <NewBotFlow onClose={onClose} onCreated={onCreated} />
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
function NewBotFlow({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (agentId: string) => void;
}) {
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
  /** How the Bot looks, saved against its id once it exists. */
  const [avatar, setAvatar] = useState<BotAvatarDesign>(
    DEFAULT_BOT_AVATAR_DESIGN,
  );
  /** The model a built-in Bot starts its conversations on; null is the catalogue's default. */
  const [model, setModel] = useState<string | null>(null);
  const catalogue = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: builtInAvailable,
  }).data;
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
  /** Starter routines ticked on the sheet, made in their own conversations once the Bot exists. */
  const [starters, setStarters] = useState<Set<StarterRoutineId>>(
    () => new Set(),
  );
  const createRoutine = useMutation(createFromPlanMutationOptions(queryClient));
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
  const busy = checking || createAgent.isPending || createRoutine.isPending;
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
    // Saved before the hand-over, so the new Bot is drawn as designed everywhere at once.
    saveBotAvatarStyle(agent.id, avatar);
    if (!managed && model && model !== catalogue?.default) {
      saveBotModel(agent.id, { model, effort: null });
    }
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
    /*
     * The ticked starter routines, the same way: each in a conversation of its own, through the
     * Routines page's own create. One refused is not a failed create; the Routines page lists what
     * was made and can make the rest.
     */
    const timezone = browserTimeZone();
    await Promise.allSettled(
      STARTER_ROUTINES.filter((starter) => starters.has(starter.id)).map(
        (starter) =>
          createRoutine.mutateAsync({
            kind: "routine",
            routine: {
              botId: agent.id,
              conversationId: NEW_CONVERSATION,
              title: starter.title,
              instruction: starter.instruction,
              cron: cronFrom(starter.schedule),
              timezone,
            },
          }),
      ),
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
        <CreatedView avatar={avatar} name={name.trim()} />
      </MotionConfig>
    );
  }

  const submit = () => {
    if (!canContinue) return;
    // The failure is shown from the mutation's own state; nothing more to do with it here.
    void Promise.resolve(advance()).catch(() => undefined);
  };

  const subtitle =
    step === "about" && !custom
      ? `Runs here, powered by ${OPENBOT_HARNESS_NAME}`
      : "Bring your own agent";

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
          <div className="flex items-center gap-3.5">
            {/* Shares its layout id with the avatar on the created view, so it travels there. */}
            <motion.div className="w-fit" layoutId={AVATAR_LAYOUT_ID}>
              <AvatarButton
                disabled={busy}
                onChange={setAvatar}
                value={avatar}
              />
            </motion.div>
            <div className="min-w-0 flex-1">
              <SheetTitle className="font-semibold text-[17px] leading-tight tracking-[-0.015em]">
                New Bot
              </SheetTitle>
              <p className="mt-0.5 truncate text-[12.5px] text-muted-foreground">
                {subtitle}
              </p>
            </div>
            {/* Only on the way through the custom-agent steps: a Bot that runs here is one step. */}
            {custom || step !== "about" ? (
              <StepMeter index={STEPS.indexOf(step)} total={STEPS.length} />
            ) : null}
          </div>

          <motion.div
            animate={{ opacity: 1, x: 0 }}
            className="mt-6"
            initial={{ opacity: 0, x: 24 * direction }}
            key={step}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            {step === "about" ? (
              <>
                <AboutStep
                  apps={giveable}
                  catalogue={builtInAvailable ? catalogue : undefined}
                  instructions={instructions}
                  isolation={{
                    checked: isolated,
                    available: isolationAvailable,
                    allowed: isolationAllowed,
                    onChange: setIsolated,
                  }}
                  leftOut={leftOut}
                  model={model}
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
                  onConnections={onClose}
                  onInstructions={setInstructions}
                  onModel={setModel}
                  onName={(value) => {
                    setName(value);
                    setNameError(undefined);
                  }}
                  onStarter={(id, on) =>
                    setStarters((current) => {
                      const next = new Set(current);
                      if (on) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                  onVisibility={setVisibility}
                  personal={personal}
                  starters={starters}
                  turnedOn={turnedOn}
                  visibility={visibility}
                />
                {!builtInAvailable && (
                  <p
                    className={cn(
                      LIQUID_INSET,
                      "mt-5 text-pretty rounded-[12px] px-3 py-2.5 text-[13px] text-muted-foreground",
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
          <div className="mt-auto pt-7">
            <CustomAgentCta disabled={busy} onConnect={toCustom} />
          </div>
        ) : null}

        {createAgent.error ? (
          <p
            className="mt-4 flex items-start gap-2 rounded-[10px] bg-[color-mix(in_oklch,var(--destructive)_8%,transparent)] px-3 py-2.5 text-[13px] text-destructive"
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
            variant="outline"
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
              : createAgent.isPending || createRoutine.isPending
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

/**
 * The Bot's face, beside the sheet's title, and the way into designing it: pressed, it opens a
 * small popover with the designer, so the form itself stays a form.
 */
function AvatarButton({
  value,
  onChange,
  disabled,
}: {
  value: BotAvatarDesign;
  onChange: (next: BotAvatarDesign) => void;
  disabled?: boolean;
}) {
  const theme = useGlassTheme();
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Customize avatar"
        className={cn(
          LIQUID_FOCUS,
          "group/avatar relative grid size-14 shrink-0 place-items-center rounded-full",
          "transition-transform duration-150 ease-out hover:scale-[1.04] active:scale-[0.97] motion-reduce:transition-none motion-reduce:hover:scale-100",
          "disabled:pointer-events-none disabled:opacity-60",
        )}
        disabled={disabled}
        type="button"
      >
        <BotAvatar
          color={value.color}
          eyewear={value.eyewear}
          finish={value.finish}
          className="pointer-events-none -m-1.5"
          shape={value.shape}
          size={68}
          theme={theme}
          topper={value.topper}
        />
        {/* The pencil says it can be pressed; it sits on the popover colour so it reads on any face. */}
        <span
          aria-hidden
          className="absolute right-0 bottom-0 grid size-5 place-items-center rounded-full bg-popover text-muted-foreground shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_12%,transparent),0_1px_3px_rgb(0_0_0/0.18)] transition-colors group-hover/avatar:text-foreground"
        >
          <IconPencil className="size-2.5" stroke={2.25} />
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[344px] gap-3 rounded-[20px] p-3"
        side="bottom"
        sideOffset={10}
      >
        <PopoverTitle className="px-0.5 font-semibold text-[13px] tracking-[-0.005em]">
          Avatar
        </PopoverTitle>
        <BotAvatarDesigner onChange={onChange} value={value} />
      </PopoverContent>
    </Popover>
  );
}

/** Said when a Mastra create failed without a sentence of the server's own. */
export const MASTRA_UNREACHABLE =
  "Couldn't reach a Mastra server at that address.";

/** How long the created view holds before handing over to the new Bot's page. */
const CREATED_BEAT_MS = 1600;
/** Shorter with reduced motion: nothing is moving, so the pause is only long enough to read. */
const CREATED_BEAT_REDUCED_MS = 900;
const AVATAR_LAYOUT_ID = "new-bot-avatar";

/**
 * The beat between the Bot existing and the person arriving at it.
 *
 * The avatar that has sat beside the title travels to the middle, grows, and a check settles beside
 * it while the Bot is named as ready. Then the caller closes the sheet and takes the person there.
 *
 * It is a status, announced once, with nothing to press: closing the sheet now leaves the Bot made
 * and on the roster, which is the same place the hand-over would have led.
 */
function CreatedView({
  name,
  avatar,
}: {
  name: string;
  avatar: BotAvatarDesign;
}) {
  const theme = useGlassTheme();
  return (
    <div
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 text-center"
      role="status"
    >
      <div className="relative">
        <motion.div
          layoutId={AVATAR_LAYOUT_ID}
          transition={{ type: "spring", bounce: 0.25, duration: 0.7 }}
        >
          <BotAvatar
            color={avatar.color}
            eyewear={avatar.eyewear}
            finish={avatar.finish}
            shape={avatar.shape}
            size={96}
            theme={theme}
            topper={avatar.topper}
          />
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

const VISIBILITY_TABS = [
  { value: "private", label: "Private" },
  { value: "public", label: "Public" },
] as const;

/** A 13px field label, the sheet's one label style. */
const LABEL = "font-medium text-[13px] text-foreground tracking-[-0.003em]";
/** A grouped list's surface: one quiet inset, rows inside it split by an inset hairline. */
const GROUP = cn(LIQUID_INSET, "overflow-hidden rounded-[14px]");
/** A row of a grouped list: title and summary on the left, its control on the right. */
const ROW = "flex min-h-[52px] items-center gap-3 px-3.5 py-2.5";
const ROW_TITLE = "block font-medium text-[13px] text-foreground";
const ROW_SUMMARY = "block text-pretty text-[12px] text-muted-foreground";

/**
 * Shared details for both hosting paths. Name is required; instructions are optional.
 *
 * Below them, one grouped list of settings in the macOS manner — the model a built-in Bot runs on,
 * who can see it and whether it gets a computer of its own — then the apps it can use. Settings that
 * do not apply (a model where none can be picked, visibility in the personal edition) are left out
 * rather than shown disabled; Isolated is the exception, see {@link IsolatedRow}.
 */
function AboutStep({
  personal,
  apps,
  turnedOn,
  leftOut,
  onApp,
  onConnections,
  isolation,
  catalogue,
  model,
  onModel,
  name,
  nameError,
  instructions,
  visibility,
  onName,
  onInstructions,
  onVisibility,
  starters,
  onStarter,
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
  /** Closes the sheet on the way to Connections. */
  onConnections: () => void;
  isolation: IsolationChoice;
  /** Undefined where the Bot cannot run here, or the models are still loading. */
  catalogue: ModelCatalogue | undefined;
  model: string | null;
  onModel: (value: string | null) => void;
  personal: boolean;
  starters: Set<StarterRoutineId>;
  onStarter: (id: StarterRoutineId, on: boolean) => void;
}) {
  const rows: Array<{ key: string; node: ReactNode }> = [];
  if (catalogue?.choosable) {
    rows.push({
      key: "model",
      node: <ModelRow catalogue={catalogue} onChange={onModel} value={model} />,
    });
  }
  if (!personal) {
    rows.push(
      {
        key: "visibility",
        node: (
          <div className={ROW}>
            <span className="min-w-0 flex-1">
              <span className={ROW_TITLE}>Who can see it</span>
              <span className={ROW_SUMMARY}>
                {visibility === "private"
                  ? "Only you can see it and talk to it."
                  : "Everyone in your company can find and use it."}
              </span>
            </span>
            <SegmentedTabs
              aria-label="Who can see it"
              onValueChange={onVisibility}
              options={VISIBILITY_TABS}
              size="sm"
              value={visibility}
            />
          </div>
        ),
      },
      {
        key: "isolated",
        node: <IsolatedRow isPublic={visibility === "public"} {...isolation} />,
      },
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label className={LABEL} htmlFor="new-bot-name">
            Name
          </label>
          <Input
            aria-describedby={nameError ? "new-bot-name-error" : undefined}
            aria-invalid={Boolean(nameError)}
            autoComplete="off"
            autoFocus
            id="new-bot-name"
            maxLength={80}
            onChange={(event) => onName(event.target.value)}
            placeholder="Expense Review"
            value={name}
          />
          {nameError && (
            <p
              className="text-destructive text-xs"
              id="new-bot-name-error"
              role="alert"
            >
              {nameError}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label
            className={cn(LABEL, "flex items-baseline justify-between")}
            htmlFor="new-bot-instructions"
          >
            Instructions
            <span className="font-normal text-[12px] text-muted-foreground">
              Optional
            </span>
          </label>
          <Textarea
            autoComplete="off"
            className="min-h-[104px] resize-none"
            id="new-bot-instructions"
            maxLength={1000}
            onChange={(event) => onInstructions(event.target.value)}
            placeholder="Review receipts, categorize expenses, and prepare reimbursement reports."
            rows={4}
            value={instructions}
          />
        </div>
      </div>

      {rows.length > 0 ? (
        <div className={GROUP}>
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              {index > 0 ? <hr className="liquid-divider-inset" /> : null}
              {row.node}
            </Fragment>
          ))}
        </div>
      ) : null}

      {personal ? (
        <EveryAppList onConnections={onConnections} turnedOn={turnedOn} />
      ) : (
        <AppsCapabilities
          apps={apps.map((app) => ({
            key: app.key,
            logo: app.logo,
            name: app.displayName,
          }))}
          footnote="It always uses the account of whoever is asking."
          leftOut={leftOut}
          onApp={onApp}
          onConnections={onConnections}
        />
      )}

      <RoutinesSection
        onConnections={onConnections}
        onStarter={onStarter}
        starters={starters}
      />
    </div>
  );
}

/** A section's heading, with a quiet link out on the right. */
function SectionHeading({
  title,
  link,
  to,
  onNavigate,
}: {
  title: string;
  link: string;
  to: "/connections" | "/routines";
  onNavigate: () => void;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 px-0.5">
      <h3 className={LABEL}>{title}</h3>
      <Link
        className="inline-flex items-center gap-0.5 rounded-full font-medium text-[12px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:underline"
        onClick={onNavigate}
        to={to}
      >
        {link}
        <IconArrowUpRight aria-hidden className="size-3" stroke={2} />
      </Link>
    </div>
  );
}

function AppsHeading({ onConnections }: { onConnections: () => void }) {
  return (
    <SectionHeading
      link="Connections"
      onNavigate={onConnections}
      title="Apps"
      to="/connections"
    />
  );
}

type AppCardItem = { key: string; name: string; logo?: string | null };

/**
 * The one card surface both grids share: an 11px tile on a hairline, its icon badge 8px inside it.
 * Elevation is declared once, by the hairline and a faint fill; there is no shadow.
 */
const TILE =
  "rounded-[11px] border border-foreground/[0.08] bg-card/85 dark:border-white/[0.07] dark:bg-white/[0.04]";
const TILE_INTERACTIVE = cn(
  LIQUID_FOCUS,
  "cursor-pointer transition-[background-color,border-color,transform] duration-150 ease-out motion-reduce:transition-none",
  "hover:bg-card dark:hover:bg-white/[0.06] active:scale-[0.985] motion-reduce:active:scale-100",
);
/** A compact app card: the app's own mark and its name. */
const APP_CARD = cn(TILE, "flex h-11 min-w-0 items-center gap-2.5 px-2.5");

/**
 * The apps a new Bot can reach, as a two-column grid of compact cards with each vendor's real mark.
 * Routines is not among them: it is not an app someone connects but something OpenBot does, and
 * has a section of its own below.
 *
 * With `onApp` each card carries a switch (team edition: an app can be left out of this Bot);
 * without it the cards only name what every Bot gets (personal edition).
 */
function AppsCapabilities({
  apps,
  footnote,
  leftOut,
  onApp,
  onConnections,
}: {
  apps: AppCardItem[];
  footnote: string;
  leftOut?: Set<string>;
  onApp?: (app: string, used: boolean) => void;
  onConnections: () => void;
}) {
  const external = apps.filter((app) => app.key !== ALWAYS_ON_APP);
  return (
    <section className="flex flex-col gap-2">
      <AppsHeading onConnections={onConnections} />
      {external.length > 0 ? (
        <>
          <ul aria-label="Apps" className="grid grid-cols-2 gap-2">
            {external.map((app) => (
              <li className="min-w-0" key={app.key}>
                <AppCard app={app} leftOut={leftOut} onApp={onApp} />
              </li>
            ))}
          </ul>
          <p className="px-0.5 text-[12px] text-muted-foreground">{footnote}</p>
        </>
      ) : (
        <ul aria-label="Apps" className="grid grid-cols-2 gap-2">
          <li className="min-w-0">
            <Link
              className={cn(
                APP_CARD,
                TILE_INTERACTIVE,
                "font-medium text-[13px] text-muted-foreground hover:text-foreground",
              )}
              onClick={onConnections}
              to="/connections"
            >
              <span
                aria-hidden
                className="grid size-7 shrink-0 place-items-center rounded-[8px] bg-foreground/[0.05] dark:bg-white/[0.07]"
              >
                <IconPlus className="size-3.5" stroke={2} />
              </span>
              Connect apps
            </Link>
          </li>
        </ul>
      )}
    </section>
  );
}

function AppCard({
  app,
  leftOut,
  onApp,
}: {
  app: AppCardItem;
  leftOut?: Set<string>;
  onApp?: (app: string, used: boolean) => void;
}) {
  const id = `new-bot-app-${app.key}`;
  const checked = !leftOut?.has(app.key);
  const body = (
    <>
      <AppIcon appKey={app.key} logo={app.logo} name={app.name} size="sm" />
      <span
        className="min-w-0 flex-1 truncate font-medium text-[13px] text-foreground leading-tight tracking-[-0.003em]"
        title={app.name}
      >
        {app.name}
      </span>
    </>
  );
  if (!onApp) return <div className={APP_CARD}>{body}</div>;
  return (
    <label
      className={cn(
        APP_CARD,
        "cursor-pointer transition-colors hover:bg-card dark:hover:bg-white/[0.06]",
        !checked &&
          "[&_[data-slot=app-icon]]:opacity-50 [&>span:nth-child(2)]:text-muted-foreground",
      )}
      htmlFor={id}
    >
      {body}
      <Switch
        checked={checked}
        id={id}
        onCheckedChange={(next) => onApp(app.key, next)}
        size="sm"
      />
    </label>
  );
}

/**
 * Starter routines a new Bot can begin with, each a plain schedule the Routines page could have
 * made: a title, the instruction it runs, and when. Ticked ones are created once the Bot exists.
 */
const STARTER_ROUTINES = [
  {
    id: "morning-brief",
    title: "Morning brief",
    days: "Weekdays",
    schedule: { ...ROUTINE_FORM_DEFAULTS, repeat: "weekdays", time: "09:00" },
    instruction:
      "Give me a short brief to start the day: what's on today, what needs a reply, and anything that changed since yesterday.",
    icon: IconSunrise,
    tint: "bg-orange-500/12 text-orange-600 dark:bg-orange-400/15 dark:text-orange-300",
  },
  {
    id: "daily-check-in",
    title: "Daily check-in",
    days: "Every day",
    schedule: { ...ROUTINE_FORM_DEFAULTS, repeat: "daily", time: "18:00" },
    instruction:
      "Check in on how the day went and list anything to follow up on tomorrow.",
    icon: IconMessageCircleCheck,
    tint: "bg-sky-500/12 text-sky-600 dark:bg-sky-400/15 dark:text-sky-300",
  },
  {
    id: "weekly-wrap-up",
    title: "Weekly wrap-up",
    days: "Fridays",
    schedule: {
      ...ROUTINE_FORM_DEFAULTS,
      repeat: "weekly",
      weekday: "5",
      time: "17:00",
    },
    instruction:
      "Wrap up the week: what got done, what is still open, and what is next.",
    icon: IconCalendarWeek,
    tint: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300",
  },
] as const satisfies ReadonlyArray<{
  id: string;
  title: string;
  days: string;
  schedule: Schedule;
  instruction: string;
  icon: typeof IconSunrise;
  tint: string;
}>;

type StarterRoutineId = (typeof STARTER_ROUTINES)[number]["id"];

/** A routine tile, Shortcuts-style: badge and indicator on top, title and schedule below. */
const ROUTINE_CARD = cn(
  TILE,
  TILE_INTERACTIVE,
  "flex min-w-0 flex-col gap-2 p-2.5 text-left",
);
const ROUTINE_BADGE =
  "grid size-7 shrink-0 place-items-center rounded-[8px] transition-colors duration-150";
const ROUTINE_TITLE =
  "block truncate font-medium text-[12.5px] text-foreground leading-tight tracking-[-0.003em]";
const ROUTINE_SCHEDULE =
  "mt-0.5 block truncate text-[11px] text-muted-foreground tabular-nums leading-tight";

/**
 * Routines the Bot starts with: three starters to tick and a way to schedule one's own. A ticked
 * starter takes an accent hairline and a filled check, drawn inside the tile so nothing shifts.
 */
function RoutinesSection({
  starters,
  onStarter,
  onConnections,
}: {
  starters: Set<StarterRoutineId>;
  onStarter: (id: StarterRoutineId, on: boolean) => void;
  /** Closes the sheet on the way out to Routines. */
  onConnections: () => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading
        link="All routines"
        onNavigate={onConnections}
        title="Routines"
        to="/routines"
      />
      <ul aria-label="Routines" className="grid grid-cols-2 gap-2">
        {STARTER_ROUTINES.map((starter) => {
          const on = starters.has(starter.id);
          const Icon = starter.icon;
          return (
            <li className="min-w-0" key={starter.id}>
              <button
                aria-pressed={on}
                className={cn(
                  ROUTINE_CARD,
                  "w-full",
                  "aria-pressed:border-[color-mix(in_oklch,var(--primary)_55%,transparent)] aria-pressed:bg-[color-mix(in_oklch,var(--primary)_5%,var(--card))]",
                  "dark:aria-pressed:border-[color-mix(in_oklch,var(--primary)_60%,transparent)] dark:aria-pressed:bg-[color-mix(in_oklch,var(--primary)_9%,transparent)]",
                )}
                onClick={() => onStarter(starter.id, !on)}
                type="button"
              >
                <span className="flex w-full items-center justify-between">
                  <span aria-hidden className={cn(ROUTINE_BADGE, starter.tint)}>
                    <Icon className="size-4" stroke={1.75} />
                  </span>
                  <SelectionMark on={on} />
                </span>
                <span className="w-full min-w-0">
                  <span className={ROUTINE_TITLE}>{starter.title}</span>
                  <span className={ROUTINE_SCHEDULE}>
                    {starter.days} · {clockTime(starter.schedule.time)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        <li className="min-w-0">
          <Link
            className={cn(ROUTINE_CARD, "h-full")}
            onClick={onConnections}
            to="/routines/new"
          >
            <span className="flex w-full items-center justify-between">
              <span
                aria-hidden
                className={cn(
                  ROUTINE_BADGE,
                  "bg-foreground/[0.05] text-muted-foreground dark:bg-white/[0.07]",
                )}
              >
                <IconPlus className="size-4" stroke={1.75} />
              </span>
              <IconArrowUpRight
                aria-hidden
                className="size-3.5 text-muted-foreground/70"
                stroke={2}
              />
            </span>
            <span className="w-full min-w-0">
              <span className={ROUTINE_TITLE}>Custom routine</span>
              <span className={ROUTINE_SCHEDULE}>Schedule your own</span>
            </span>
          </Link>
        </li>
      </ul>
      <p className="px-0.5 text-[12px] text-muted-foreground">
        Each one you pick starts in its own chat with this Bot.
      </p>
    </section>
  );
}

/** The check in a routine tile's corner: a hairline ring, filled in the accent once ticked. */
function SelectionMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[18px] place-items-center rounded-full transition-[background-color,box-shadow] duration-150 motion-reduce:transition-none",
        on
          ? "bg-primary text-primary-foreground"
          : "shadow-[inset_0_0_0_1.5px_color-mix(in_oklch,var(--foreground)_18%,transparent)]",
      )}
    >
      <IconCheck
        className={cn(
          "size-3 transition-[opacity,transform] duration-150 motion-reduce:transition-none",
          on ? "scale-100 opacity-100" : "scale-50 opacity-0",
        )}
        stroke={3}
      />
    </span>
  );
}

/**
 * The model a built-in Bot starts each conversation on, from the same catalogue the composer's
 * picker offers. The create API takes no model, so the pick is remembered for the Bot in this
 * browser (`lib/settings/bot-models.ts`) and seeds its new conversations; the composer can still
 * change it per conversation.
 */
function ModelRow({
  catalogue,
  value,
  onChange,
}: {
  catalogue: ModelCatalogue;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const current =
    catalogue.models.find((option) => option.id === value) ??
    catalogue.models.find((option) => option.id === catalogue.default);
  return (
    <div className={ROW}>
      <span className="min-w-0 flex-1">
        <label className={ROW_TITLE} htmlFor="new-bot-model">
          Model
        </label>
        <span className={ROW_SUMMARY}>
          What it thinks with. You can switch per chat.
        </span>
      </span>
      <Select
        onValueChange={(next) =>
          onChange(next === catalogue.default ? null : String(next))
        }
        value={current?.id ?? catalogue.default}
      >
        <SelectTrigger
          className="h-8 max-w-[220px] rounded-full pr-2.5 pl-3 text-[13px] font-medium"
          id="new-bot-model"
          size="sm"
        >
          <SelectValue>
            {current ? (
              <>
                <ModelMark model={current} />
                <span className="truncate">{current.label}</span>
              </>
            ) : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          align="end"
          alignItemWithTrigger={false}
          className="max-h-80 w-64"
        >
          <SelectGroup>
            {catalogue.models.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                <ModelMark model={option} />
                <span className="truncate">{option.label}</span>
                {option.id === catalogue.default ? (
                  <span className="ml-auto pl-2 font-normal text-[11.5px] text-muted-foreground">
                    Default
                  </span>
                ) : null}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

/** A model's mark, or a plain cube where its maker has none vendored. */
function ModelMark({ model }: { model: ModelOption }) {
  return markFor(model.vendor) ? (
    <HarnessMark
      className="size-3.5"
      id={model.vendor ?? null}
      name={model.label}
    />
  ) : (
    <IconCube aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  );
}

/**
 * The personal edition's apps: every app that is turned on, by name, with nothing to switch. A new
 * Bot gets all of them, as every Bot has, and turning one off in Connections takes it from every Bot
 * (`EVERY_BOT_REFUSAL` in server/src/plugins/personal-defaults.ts). A switch would promise a choice
 * the server doesn't offer.
 */
function EveryAppList({
  turnedOn,
  onConnections,
}: {
  turnedOn: UseQueryResult<PluginServer[]>;
  onConnections: () => void;
}) {
  if (turnedOn.isPending || turnedOn.error) {
    return (
      <section className="flex flex-col gap-2">
        <AppsHeading onConnections={onConnections} />
        {turnedOn.isPending ? (
          <Loading label="Loading your apps">
            <ShimmerBar h={88} radius={14} />
          </Loading>
        ) : (
          <InlineError
            className="mt-0"
            onRetry={() => void turnedOn.refetch()}
            retrying={turnedOn.isFetching}
          >
            Couldn't load your apps.
          </InlineError>
        )}
      </section>
    );
  }
  return (
    <AppsCapabilities
      apps={(turnedOn.data ?? []).map((server) => ({
        key: server.id,
        logo: server.logo,
        name: server.title,
      }))}
      footnote="Every Bot can use every app you turn on in Connections."
      onConnections={onConnections}
    />
  );
}

/** The Isolated switch's state and what decides whether it can be turned on. */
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
 * One switch rather than a choice of two, because sharing the person's computer is the answer that
 * needs nothing and costs nothing more; Isolated is the exception somebody opts into. What it means
 * is in the tooltip beside it, and for a public Bot that includes who else ends up on that computer.
 *
 * NEVER HIDDEN. Where it cannot be turned on it is drawn disabled with the reason in place of its
 * summary, so somebody who heard about Isolated Bots finds out here why they cannot have one rather
 * than wondering where it went.
 */
function IsolatedRow({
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
    <div className={ROW}>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <label
            className={cn(
              ROW_TITLE,
              reason === null ? "cursor-pointer" : "opacity-55",
            )}
            htmlFor="new-bot-isolated"
          >
            Its own computer
          </label>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label="What Isolated means"
                  className="size-5 text-muted-foreground"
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
        </span>
        <span className={ROW_SUMMARY} id="new-bot-isolated-summary">
          {reason ?? "Isolated, instead of sharing yours."}
        </span>
      </span>
      <Switch
        aria-describedby="new-bot-isolated-summary"
        checked={checked && reason === null}
        disabled={reason !== null}
        id="new-bot-isolated"
        onCheckedChange={(next) => onChange(next === true)}
        size="sm"
      />
    </div>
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
