import type { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { BotBrowser } from "../browser/bot-browser";
import type { ComputerGateway } from "./gateway";
import {
  act,
  badDeltaY,
  errorBody,
  handoffId,
  seatOf,
  statusFor,
  usableDeltaY,
} from "./route-context";

/**
 * Registers human-in-the-loop control handoff, secret supply, and human input routes.
 */
export function registerControlRoutes(
  routes: Hono<{ Variables: AppVariables }>,
  gateway: ComputerGateway,
  botBrowser?: BotBrowser,
) {
  /**
   * Who has the wheel. Polled by the surface next to the screen, so the person sees the Bot ask for
   * help without reloading anything.
   */
  routes.get("/:botId/control", async (context) => {
    try {
      return context.json(
        await gateway.control(
          await seatOf(gateway, context),
          context.req.query("requestId"),
        ),
      );
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  routes.post("/:botId/control/request", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) =>
      gateway.requestHelp(
        seat,
        actor,
        typeof body?.reason === "string" && body.reason.trim()
          ? body.reason.trim()
          : "It can't continue without you.",
        typeof body?.toolCallId === "string" ? body.toolCallId : undefined,
        // A person taking the wheel themselves says so; anything else is the Bot asking, as it always was.
        body?.source === "manual" ? "manual" : "model",
      ),
    ),
  );

  routes.post("/:botId/control/take", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) =>
      gateway.takeControl(seat, actor, handoffId(body)),
    ),
  );

  /*
   * Handing the wheel back, or the Bot's request being cancelled, ends any recording in the Bot's browser (the computer
   * ends it), and every Recorder connection the browser holds goes with it: the Bot's network stops letting the Recorder
   * out (browser/bot-browser.ts). A Bot whose wheel a person held acts again only once it is handed back here.
   */
  routes.post("/:botId/control/release", (context) =>
    act(context, gateway.seatFor, async (seat, actor, body) => {
      let state: Awaited<ReturnType<typeof gateway.releaseControl>>;
      try {
        state = await gateway.releaseControl(seat, actor, handoffId(body));
      } catch (error) {
        // The computer may have handed it back though its answer never came (a timeout): what it says now decides.
        await botBrowser?.wheelMayHaveReturned(seat);
        throw error;
      }
      await botBrowser?.wheelReturned(seat);
      return state;
    }),
  );

  routes.post("/:botId/control/cancel", (context) =>
    act(context, gateway.seatFor, async (seat, actor, body) => {
      let state: Awaited<ReturnType<typeof gateway.cancelControl>>;
      try {
        state = await gateway.cancelControl(seat, actor, handoffId(body));
      } catch (error) {
        await botBrowser?.wheelMayHaveReturned(seat);
        throw error;
      }
      await botBrowser?.wheelReturned(seat);
      return state;
    }),
  );

  /** The Bot asking for a value it must not be told. */
  routes.post("/:botId/control/secret", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) => {
      if (typeof body?.ref !== "string" || !body.ref) {
        return {
          error:
            "Say which field the value goes in, using a ref from your snapshot.",
        };
      }
      if (
        typeof body?.snapshotId !== "number" ||
        !Number.isInteger(body.snapshotId)
      ) {
        return { error: "The snapshotId the ref came from is required." };
      }
      return gateway.requestSecret(seat, actor, {
        label:
          typeof body?.label === "string" && body.label.trim()
            ? body.label.trim()
            : "the value this page is asking for",
        ref: body.ref,
        snapshotId: body.snapshotId,
      });
    }),
  );

  /**
   * A person supplying it.
   *
   * The value is read from the body, passed straight through, and referred to nowhere else. Its own
   * route rather than a `kind` on the input route below, so that grepping for where a secret can enter
   * this server returns exactly one place. Must be registered before `/:botId/human/:kind`.
   */
  routes.post("/:botId/human/secret", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) => {
      if (typeof body?.text !== "string" || !body.text) {
        return { error: "A value is required." };
      }
      return gateway.supplySecret(seat, actor, body.text);
    }),
  );

  /**
   * A person's own mouse and keyboard.
   *
   * Not through the policy decision, and not audited per keystroke. See `ComputerGateway.humanInput`.
   */
  routes.post("/:botId/human/:kind", async (context) => {
    const kind = context.req.param("kind");
    if (
      kind !== "click" &&
      kind !== "type" &&
      kind !== "key" &&
      kind !== "scroll"
    ) {
      return context.json({ error: "Unknown input." }, 400);
    }
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (kind === "click") {
      if (
        typeof body?.x !== "number" ||
        !Number.isFinite(body.x) ||
        typeof body?.y !== "number" ||
        !Number.isFinite(body.y)
      ) {
        return context.json(
          { error: "A click needs numeric x and y coordinates." },
          400,
        );
      }
    }
    if (kind === "type") {
      if (typeof body?.text !== "string") {
        return context.json({ error: "The text to enter is required." }, 400);
      }
    }
    if (kind === "key") {
      if (typeof body?.key !== "string" || !body.key) {
        return context.json(
          { error: "A key name is required, such as Enter or Tab." },
          400,
        );
      }
    }
    if (kind === "scroll" && !usableDeltaY(body?.deltaY)) {
      return context.json(badDeltaY, 400);
    }
    try {
      return context.json(
        await gateway.humanInput(await seatOf(gateway, context), {
          ...(body ?? {}),
          // Last, so the checked value wins over any body `kind` field.
          kind,
        } as Parameters<typeof gateway.humanInput>[1]),
      );
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });
}
