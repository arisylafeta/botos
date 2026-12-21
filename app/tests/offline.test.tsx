import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { Offline } from "../src/components/states/offline";
import {
  askWhetherOpenBotAnswers,
  deploymentQueryOptions,
} from "../src/lib/deployment/queries";
import { queryClient } from "../src/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  mock.restore();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("Offline uses Supabots branding when online and unreachable", () => {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  });
  const view = render(<Offline onRetry={() => undefined} />);
  expect(view.getByText("Couldn't reach Supabots")).toBeTruthy();
  expect(
    view.getByText(
      "Supabots didn't answer. Check your connection, then try again.",
    ),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("OpenBot");
  expect(view.container.textContent).not.toContain("BotOS");
});

test("deployment query fallback messages use Supabots branding", async () => {
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => new Response("Not JSON", { status: 500 }), {
      preconnect: globalThis.fetch.preconnect,
    }),
  );

  await expect(
    queryClient.fetchQuery({
      ...deploymentQueryOptions(),
      retry: false,
    }),
  ).rejects.toThrow("Couldn't load Supabots deployment details.");

  await expect(askWhetherOpenBotAnswers()).resolves.toBeUndefined();
});
