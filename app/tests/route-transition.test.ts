import { describe, expect, it } from "bun:test";
import {
  classifyRouteTransition,
  resolveViewTransitionTypes,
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

  it("returns fade for identical or missing source paths and resolves transition types", () => {
    expect(classifyRouteTransition("/board", "/board")).toBe("fade");
    expect(classifyRouteTransition(undefined, "/board")).toBe("fade");
    expect(
      resolveViewTransitionTypes({
        fromLocation: { pathname: "/board" },
        toLocation: { pathname: "/settings/general" },
        pathChanged: true,
      }),
    ).toEqual(["push"]);
    expect(
      resolveViewTransitionTypes({
        fromLocation: { pathname: "/board" },
        toLocation: { pathname: "/board" },
        pathChanged: false,
      }),
    ).toBe(false);
  });
});
