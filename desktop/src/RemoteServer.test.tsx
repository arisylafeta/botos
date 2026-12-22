/**
 * A self-hosted BotOS server, chosen on the first screen or kept from before, opens in the window without anything of
 * this computer's own installation being asked for, and without a sign-in relay.
 */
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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeCalls: string[] = [];
let invokeHandler: Invoke = async () => null;

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push(command);
    return invokeHandler(command, args);
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

// The real marks draw vendored files through Vite's glob, which a test has no Vite for.
mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <img alt={name} />,
}));

const { App } = await import("./App");
const { RemoteServer } = await import("./RemoteServer");
const { REMOTE_SERVER_KEY, THIS_COMPUTER } = await import("./remoteServerUrl");

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  localStorage.clear();
  invokeCalls = [];
  invokeHandler = async () => null;
  mock.restore();
});
afterAll(() => GlobalRegistrator.unregister());

/** Where the window was sent, instead of leaving the test's page. */
function watchNavigation() {
  return spyOn(window.location, "replace").mockImplementation(() => {});
}

/** The setup page's own requests answer as a server that is up, or one that is down. */
function serverIs(up: boolean) {
  const asked: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: unknown) => {
    asked.push(String(url));
    if (!up) throw new TypeError("Load failed");
    return new Response(null, { status: 200 });
  }) as typeof fetch);
  return asked;
}

test("a server kept from before opens at launch, and nothing of this computer's installation is asked for", async () => {
  localStorage.setItem(REMOTE_SERVER_KEY, "https://bots.example.com");
  const navigated = watchNavigation();
  const asked = serverIs(true);
  render(<App />);
  await waitFor(() =>
    expect(navigated).toHaveBeenCalledWith("https://bots.example.com"),
  );
  expect(asked).toEqual(["https://bots.example.com/health"]);
  // Only the notice is asked for (Settings may have asked to choose); never `connection` or any local step.
  expect(invokeCalls).toEqual(["take_connection_notice"]);
});

test("a kept server that doesn't answer shows its address and why, and this computer is still a way on", async () => {
  localStorage.setItem(REMOTE_SERVER_KEY, "http://192.168.1.20:3200");
  const navigated = watchNavigation();
  serverIs(false);
  // Back on the shell's own question; its answer here keeps the test off a whole local setup.
  invokeHandler = async (command) =>
    command === "connection"
      ? {
          mode: "connected",
          address: "https://supabots.example.com",
          signedIn: false,
        }
      : null;
  const view = render(<App />);
  expect(
    await view.findByText(/Nothing answered at http:\/\/192\.168\.1\.20:3200/),
  ).toBeTruthy();
  expect(
    (view.getByLabelText("Server address") as HTMLInputElement).value,
  ).toBe("http://192.168.1.20:3200");
  expect(navigated).not.toHaveBeenCalled();

  await userEvent.click(
    view.getByRole("button", { name: "Use Supabots on this computer instead" }),
  );
  expect(localStorage.getItem(REMOTE_SERVER_KEY)).toBe(THIS_COMPUTER);
  await waitFor(() => expect(invokeCalls).toContain("connection"));
  // Back to the shell's own choice of where it runs.
  expect(await view.findByText("Set up Supabots")).toBeTruthy();
});

test("asked from Settings to choose where it runs, a kept server waits on the screen instead of opening", async () => {
  localStorage.setItem(REMOTE_SERVER_KEY, "https://bots.example.com");
  const navigated = watchNavigation();
  serverIs(true);
  invokeHandler = async (command) =>
    command === "take_connection_notice"
      ? { kind: "choose", message: null }
      : null;
  const view = render(<App />);
  expect(await view.findByText("Connect to your Supabots server")).toBeTruthy();
  expect(navigated).not.toHaveBeenCalled();
});

/** The address screen with a server that answers, and what it reached and opened. */
function addressScreen() {
  const opened: string[] = [];
  const reached: string[] = [];
  const view = render(
    <RemoteServer
      address=""
      problem={null}
      reach={async (origin) => {
        reached.push(origin);
        return { ok: true, url: origin };
      }}
      onOpen={(origin) => opened.push(origin)}
      onThisComputer={() => {}}
    />,
  );
  return { view, opened, reached };
}

test("Connect checks the typed address, keeps it and sends the window there", async () => {
  const { view, opened, reached } = addressScreen();
  await userEvent.type(
    view.getByLabelText("Server address"),
    "bots.arisylafeta.com/",
  );
  await userEvent.click(view.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(opened).toEqual(["https://bots.arisylafeta.com"]));
  expect(reached).toEqual(["https://bots.arisylafeta.com"]);
  expect(view.queryByRole("alert")).toBeNull();
});

test("plain http to a server on the internet is refused before anything is asked of it", async () => {
  const { view, opened, reached } = addressScreen();
  await userEvent.type(
    view.getByLabelText("Server address"),
    "http://bots.example.com",
  );
  await userEvent.click(view.getByRole("button", { name: "Connect" }));
  expect(view.getByRole("alert").textContent).toContain("https://");
  expect(reached).toEqual([]);
  expect(opened).toEqual([]);
});
