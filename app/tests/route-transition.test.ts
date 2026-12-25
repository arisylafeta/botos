import { describe, expect, it } from "bun:test";
import {
  classifyRouteTransition,
  resolveViewTransitionTypes,
  supportsViewTransitions,
} from "@/lib/route-transition";

describe("route-transition", () => {
  it("classifies tab-left and tab-right between primary surfaces (Chat <-> Home)", () => {
    expect(classifyRouteTransition("/channel/c1", "/board")).toBe("tab-left");
    expect(classifyRouteTransition("/board", "/channel/c1")).toBe("tab-right");
  });

  it("classifies push into secondary/settings routes and pop back to Home", () => {
    expect(classifyRouteTransition("/board", "/settings/general")).toBe("push");
    expect(classifyRouteTransition("/settings/general", "/board")).toBe("pop");
    expect(classifyRouteTransition("/routines", "/board")).toBe("pop");
  });

  it("returns fade for identical or missing source paths and guards View Transitions support", () => {
    expect(classifyRouteTransition("/board", "/board")).toBe("fade");
    expect(classifyRouteTransition(undefined, "/board")).toBe("fade");
    const types = resolveViewTransitionTypes({
      fromLocation: { pathname: "/board" },
      toLocation: { pathname: "/settings/general" },
    });
    expect(types).toEqual(supportsViewTransitions() ? ["push"] : false);
  });
});
