import { expect, test } from "bun:test";
import { router } from "../src/router";
import {
  eagerModulePreloads,
  routeBuildRollupOutputOptions,
  routeCodeSplittingOptions,
  selectedRouteSplitBehavior,
  selectOpenBotManualChunk,
} from "../vite.config";

test("provides the generated index route", () => {
  expect(router.routesByPath["/"]?.fullPath).toBe("/");
});

test("provides the generated sign-in and chat routes", () => {
  expect(router.routesByPath["/sign"]?.fullPath).toBe("/sign");
  expect(router.routesByPath["/channel/$channelId"]?.fullPath).toBe(
    "/channel/$channelId",
  );
});

test("provides the unified vault and settings routes", () => {
  expect(router.routesByPath["/settings/vault"]?.fullPath).toBe(
    "/settings/vault",
  );
  expect(router.routesByPath["/settings/models"]?.fullPath).toBe(
    "/settings/models",
  );
  expect(router.routesByPath["/admin/$"]?.fullPath).toBe("/admin/$");
});

test("splits route components without splitting loaders or providers", () => {
  expect(routeCodeSplittingOptions.defaultBehavior).toEqual([]);
  expect(selectedRouteSplitBehavior({ routeId: "/sign" })).toEqual([
    ["component"],
  ]);
  expect(
    selectedRouteSplitBehavior({ routeId: "/_authed/_app/channel/$channelId" }),
  ).toEqual([["component"]]);
  expect(
    selectedRouteSplitBehavior({ routeId: "/settings/vault" }),
  ).toEqual([["component"]]);
  expect(
    selectedRouteSplitBehavior({ routeId: "/settings/connected-accounts/" }),
  ).toEqual([["component"]]);
  expect(selectedRouteSplitBehavior({ routeId: "/" })).toBeUndefined();
});

test("uses explicit manual chunks for route components", () => {
  expect(routeBuildRollupOutputOptions.onlyExplicitManualChunks).toBe(true);
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/sign.tsx?tsr-split=component",
    ),
  ).toBe("route-sign");
  expect(
    selectOpenBotManualChunk(
      "C:\\repo\\app\\src\\routes\\_authed\\_app\\channel\\$channelId.tsx?tsr-split=component",
    ),
  ).toBe("route-channel");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed.tsx?tsr-split=component",
    ),
  ).toBe("route-shell");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app.tsx?tsr-split=component",
    ),
  ).toBe("route-shell");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app/index.tsx?tsr-split=component",
    ),
  ).toBe("route-home");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/settings/vault.tsx?tsr-split=component",
    ),
  ).toBe("route-settings");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/settings/connected-accounts/index.tsx?tsr-split=component",
    ),
  ).toBe("route-settings");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app/agents/index.tsx?tsr-split=component",
    ),
  ).toBe("route-app-secondary");
});

test("does not manually chunk lazy content or dependencies", () => {
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app/channel/$channelId.tsx?tsr-split=loader",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/components/markdown/lazy-mermaid.tsx",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/mermaid@11.12.1/node_modules/mermaid/dist/mermaid.core.mjs",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/@copilotkit+react-core@1.70.1/node_modules/@copilotkit/react-core/dist/index.js",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/react-dom@19.2.0/node_modules/react-dom/client.js",
    ),
  ).toBeUndefined();
});

test("keeps heavy lazy-only chunks out of eager module preloads", () => {
  expect(
    eagerModulePreloads([
      "assets/route-home-abc.js",
      "assets/mermaid.core-abc.js",
      "assets/katex-abc.js",
      "assets/computer-terminal-abc.js",
      "assets/goal-page-abc.js",
      "assets/broker-directory-page-abc.js",
      "assets/compose-state-abc.js",
    ]),
  ).toEqual(["assets/route-home-abc.js", "assets/compose-state-abc.js"]);
});
