import type { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { type ComputerSeat, seatText } from "./computer-key";
import {
  ActionRefusedError,
  type ComputerGateway,
  NavigationRefusedError,
} from "./gateway";
import type { PageFrameStore } from "./page-frames";
import {
  act,
  actorOf,
  asRef,
  badDeltaY,
  badRef,
  errorBody,
  frameIsOfThisPage,
  seatOf,
  statusFor,
  usableDeltaY,
} from "./route-context";

/**
 * Registers status, screenshot, read, navigation, snapshot, and browser acting routes.
 */
export function registerActionRoutes(
  routes: Hono<{ Variables: AppVariables }>,
  gateway: ComputerGateway,
  pageFrames?: PageFrameStore,
) {
  routes.get("/:botId/status", async (context) => {
    return context.json(await gateway.status(await seatOf(gateway, context)));
  });

  /**
   * The frame a watcher polls for, and never the thing that wakes a computer.
   *
   * `screenshot` goes through `locate`, and `locate` resumes a suspended computer and waits for it.
   * So the status is asked first, which reads the provider's own record and touches nothing. A
   * computer that is not ready answers 200 with `ready: false` and its state.
   */
  routes.get("/:botId/screenshot", async (context) => {
    try {
      const seat = await seatOf(gateway, context);
      const status = await gateway.status(seat);
      if (status.state !== "ready") {
        return context.json({
          ready: false,
          state: status.state,
          ...(status.reason ? { reason: status.reason } : {}),
        });
      }
      return context.json(await gateway.screenshot(seat));
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  routes.get("/:botId/read", async (context) => {
    try {
      return context.json(await gateway.read(await seatOf(gateway, context)));
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  /**
   * Photograph the page this turn just opened.
   * Awaited rather than left running, checked against the page the navigation reported, and never fatal.
   */
  async function keepFrameOf(
    seat: ComputerSeat,
    toolCallId: string,
    url: string,
    title: string,
  ) {
    if (!pageFrames) return;
    if (!toolCallId) {
      console.warn(
        `[computer] not keeping a frame of ${url}: the caller did not say which turn it was for.`,
      );
      return;
    }
    try {
      const status = await gateway.status(seat);
      if (status.state !== "ready") {
        console.warn(
          `[computer] not keeping a frame for ${toolCallId}: the computer is ${status.state}, and photographing it would wake it.`,
        );
        return;
      }
      const shot = await gateway.screenshot(seat);
      const verdict = frameIsOfThisPage(
        shot.url,
        url,
        gateway.provider.isolation,
      );
      if (!verdict.ok) {
        console.warn(
          `[computer] not keeping a frame for ${toolCallId}: ${verdict.why} rather than ${url}.`,
        );
        return;
      }
      await pageFrames.save({
        // Filed under the seat, so one person's pictures are never another's on the same Bot.
        computerId: seatText(seat),
        toolCallId,
        url,
        title,
        frame: shot.base64,
      });
    } catch (error) {
      console.warn(
        `[computer] could not keep a frame of ${url}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  routes.post("/:botId/navigate", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      url?: unknown;
      toolCallId?: unknown;
    } | null;
    if (typeof body?.url !== "string" || !body.url.trim()) {
      return context.json({ error: "A web address is required." }, 400);
    }
    const toolCallId =
      typeof body.toolCallId === "string" ? body.toolCallId : "";

    try {
      const seat = await seatOf(gateway, context);
      const result = await gateway.navigate(
        seat,
        actorOf(context.var.actor),
        body.url.trim(),
        toolCallId || undefined,
      );
      await keepFrameOf(seat, toolCallId, result.url, result.title);
      return context.json(result);
    } catch (error) {
      if (error instanceof ActionRefusedError) {
        return context.json({ error: error.message, rule: error.rule }, 403);
      }
      if (error instanceof NavigationRefusedError) {
        return context.json({ error: error.message }, 403);
      }
      return context.json(errorBody(error), statusFor(error));
    }
  });

  routes.post("/:botId/snapshot", async (context) => {
    try {
      return context.json(
        await gateway.snapshot(await seatOf(gateway, context)),
      );
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  /**
   * The acting routes.
   * Each one hands the gateway the Bot, the actor and the input, and does no checking
   * of its own beyond the shape of the request. Where a decision gets made is a single place.
   */
  routes.post("/:botId/click", (context) =>
    act(context, gateway.seatFor, (seat, actor, body, signal) => {
      const ref = asRef(body);
      if (!ref) return badRef;
      return gateway.click(seat, actor, ref, signal);
    }),
  );

  routes.post("/:botId/type", (context) =>
    act(context, gateway.seatFor, (seat, actor, body, signal) => {
      const ref = asRef(body);
      if (!ref) return badRef;
      if (typeof body?.text !== "string") {
        return { error: "The text to enter is required." };
      }
      return gateway.type(
        seat,
        actor,
        {
          ...ref,
          text: body.text,
          submit: body?.submit === true,
        },
        signal,
      );
    }),
  );

  routes.post("/:botId/key", (context) =>
    act(context, gateway.seatFor, (seat, actor, body, signal) => {
      if (typeof body?.key !== "string" || !body.key) {
        return { error: "A key name is required, such as Enter or Tab." };
      }
      const ref = asRef(body);
      return gateway.key(
        seat,
        actor,
        {
          key: body.key,
          ...(ref ?? {}),
        },
        signal,
      );
    }),
  );

  routes.post("/:botId/scroll", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) => {
      if (!usableDeltaY(body?.deltaY)) return badDeltaY;
      return gateway.scroll(seat, actor, {
        ...(typeof body?.deltaY === "number" ? { deltaY: body.deltaY } : {}),
      });
    }),
  );
}
