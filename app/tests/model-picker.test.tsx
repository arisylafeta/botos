import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  type ConversationModel,
  type ModelCatalogue,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { useConversationModel, useDraftModel } from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
  problemResponse,
} from "./models-api";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
// After the stub: a static import is hoisted and would load the real marks module first.
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

/*
 * The composer's model and thinking effort picker, and the pick a conversation keeps on the server.
 *
 * THE HARNESS IS THIS REPOSITORY'S: `GlobalRegistrator` in `beforeAll`/`afterAll` and `cleanup` in
 * `afterEach`, as `composer-collapse.test.tsx` explains. `fetch` is a fake of the API's
 * `GET`/`PUT .../people/me/model-choices/{conversationId}` holding one `{ model, effort }` per
 * conversation, and it refuses what the server refuses: a model the catalogue does not offer, and an
 * effort the model does not accept. So a pick the picker should never send fails here as it would
 * there.
 */

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    // Its provider does not say which effort it uses by default.
    {
      id: "gpt-6-sol",
      label: "GPT-6 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["minimal", "low", "medium", "high"],
      defaultEffort: "medium",
    },
    // Takes no effort at all.
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ],
};

const originalFetch = globalThis.fetch;
let pendingWrite: Promise<void> | undefined;
let saved: Record<string, ConversationModel> = {};
let writes: ({ channelId: string } & ConversationModel)[] = [];
/** What the server offers now: an admin narrowing the allowlist changes it under an open tab. */
let offered: ModelCatalogue = catalogue;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      if (catalogueView(url) === "offered")
        return Response.json(catalogueBody(offered));
      const channelId = modelChoiceConversation(url.pathname);
      if (!channelId)
        return Response.json({ error: "not served" }, { status: 404 });
      if (init?.method === "PUT") {
        const { model, effort } = JSON.parse(
          String(init.body),
        ) as ConversationModel;
        writes.push({ channelId, model, effort });
        const runs = catalogue.models.find(
          (option) => option.id === (model ?? catalogue.default),
        );
        if (!runs)
          return problemResponse(
            400,
            "VALIDATION_ERROR",
            "That model isn't available. Pick another one.",
          );
        if (effort !== null && !runs.efforts?.includes(effort))
          return problemResponse(
            400,
            "VALIDATION_ERROR",
            `${runs.label} doesn't take that thinking effort.`,
          );
        await pendingWrite;
        saved[channelId] = { model, effort };
      }
      // As the server answers a pick: one no longer offered reads as the default, and is kept.
      const pick = saved[channelId] ?? { model: null, effort: null };
      return Response.json(
        pick.model && !offered.models.some((option) => option.id === pick.model)
          ? { ...pick, model: null }
          : pick,
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  saved = {};
  writes = [];
  pendingWrite = undefined;
  offered = catalogue;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** A conversation's composer control, wired as `channel-chat.tsx` wires it. */
function Conversation({ channelId = "conversation-a" }) {
  const run = useConversationModel(channelId, catalogue);
  return (
    <ModelPicker
      catalogue={catalogue}
      onChange={run.choose}
      saving={run.saving}
      value={run.value}
    />
  );
}

/** Draw a conversation's picker once its saved pick has loaded, and open it. */
async function openPicker(name: RegExp) {
  const view = render(<Conversation />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name }));
  const popup = await view.findByRole("dialog");
  return { view, user, popup };
}

/** The thinking pill, or null when the model takes no effort. */
function effortPill(view: ReturnType<typeof render>) {
  return view.queryByRole("button", { name: /^Thinking:/ });
}

/** Open the thinking pill's popover, and its radio group of levels. */
async function openEffort(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(effortPill(view) as HTMLElement);
  const popup = await view.findByRole("dialog");
  const levels = within(popup).getByRole("radiogroup", {
    name: "Thinking effort",
  });
  return { popup, levels };
}

/** Draw a conversation's pills once its saved pick has loaded. */
async function drawConversation() {
  const view = render(<Conversation />, { wrapper });
  const user = userEvent.setup({ document });
  await view.findByRole("combobox", { name: /^Model:/ });
  return { view, user };
}

test("the model pill shows the model's mark and name, with a chevron", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-4o", effort: null }}
    />,
  );
  const trigger = getByRole("combobox", { name: "Model: GPT-4o" });
  // The name is visible now, truncated inside the pill rather than hidden behind an icon.
  expect(trigger.textContent).toBe("GPT-4o");
  expect(trigger.querySelector("img")?.getAttribute("data-mark")).toBe(
    "GPT-4o",
  );
  expect(trigger.querySelector("svg.tabler-icon-chevron-down")).not.toBeNull();
});

/** The open popup of a picker drawn on its own. */
async function openStandalone(view: ReturnType<typeof render>, name: string) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name }));
  return await view.findByRole("dialog");
}

test("a model whose maker has no mark vendored gets the app's plain model icon in the list, never an empty gap", async () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: [...catalogue.models, { id: "fast", label: "fast" }],
      }}
      onChange={() => {}}
      value={{ model: "fast", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: fast");
  const row = within(popup).getByRole("option", { name: "fast" });
  // No brand mark is invented for it, and the app's own icon holds the place.
  expect(row.querySelector("img")).toBeNull();
  expect(row.querySelector("svg.tabler-icon-cube")).not.toBeNull();
});

test("Google and xAI models carry their makers' marks in the list", async () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: [
          ...catalogue.models,
          {
            id: "gemini-3.8-flash",
            label: "Gemini 3.8 Flash",
            vendor: "google",
          },
          { id: "grok-4.7", label: "Grok 4.7", vendor: "xai" },
        ],
      }}
      onChange={() => {}}
      value={{ model: "grok-4.7", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: Grok 4.7");
  for (const label of ["Grok 4.7", "Gemini 3.8 Flash"])
    expect(
      within(popup)
        .getByRole("option", { name: label })
        .querySelector("img")
        ?.getAttribute("data-mark"),
    ).toBe(label);
});

test("the thinking pill names the chosen effort", () => {
  const view = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: "xhigh" }}
    />,
  );
  expect(view.getByRole("combobox", { name: "Model: GPT-6.1 Terra" }));
  expect(effortPill(view)?.getAttribute("aria-label")).toBe(
    "Thinking: Extra high",
  );
  expect(effortPill(view)?.textContent).toBe("Extra high");
});

test("with no effort chosen, the thinking pill names the model's own default", () => {
  const view = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: null }}
    />,
  );
  expect(effortPill(view)?.getAttribute("aria-label")).toBe("Thinking: Medium");
});

test("with no effort chosen and no default known, the thinking pill says Default", () => {
  const view = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6-sol", effort: null }}
    />,
  );
  expect(view.getByRole("combobox", { name: "Model: GPT-6 Sol" }));
  expect(effortPill(view)?.getAttribute("aria-label")).toBe(
    "Thinking: Default",
  );
});

test("with nothing to pick, the model shows as a quiet label that opens nothing", () => {
  const view = render(
    <ModelPicker
      catalogue={{ ...catalogue, choosable: false }}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: null }}
    />,
  );
  expect(view.queryByRole("combobox")).toBeNull();
  expect(view.queryByRole("button")).toBeNull();
  expect(view.container.textContent).toBe("Model: GPT-6.1 Terra");
});

test("with a single model, it shows as the same quiet label", () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: catalogue.models.filter((model) => model.id === "gpt-5.5"),
      }}
      onChange={() => {}}
      value={{ model: "gpt-5.5", effort: null }}
    />,
  );
  expect(view.queryByRole("combobox")).toBeNull();
  expect(view.container.textContent).toBe("Model: GPT-5.5");
});

test("there is no picker before the models have loaded", () => {
  const { container } = render(
    <ModelPicker catalogue={undefined} onChange={() => {}} value={undefined} />,
  );
  expect(container.innerHTML).toBe("");
});

test("the default model's row is tagged in quiet text, and the default effort is named as one", async () => {
  // The model row's tag used to share the highlight's fill and vanish on the row in use.
  saved["conversation-a"] = { model: "gpt-5.5", effort: null };
  const { popup, view, user } = await openPicker(/GPT-5\.5/);
  const tag = within(popup).getByText("Default");
  expect(tag.closest("[role=option]")?.textContent).toBe("GPT-5.5Default");
  expect(tag.className).toContain("text-muted-foreground");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const { levels } = await openEffort(view, user);
  expect(
    within(levels).getByRole("radio", { name: "Medium (default)" }),
  ).toBeTruthy();
});

test("choosing an effort saves the model with it, and the pill names it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user } = await drawConversation();
  const { levels } = await openEffort(view, user);
  expect(
    within(levels)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["None", "Low", "Medium (default)", "High", "Extra high"]);
  // Nothing chosen yet, so the model's own default is the one in use.
  expect(
    within(levels)
      .getByRole("radio", { name: "Medium (default)" })
      .getAttribute("aria-checked"),
  ).toBe("true");

  await user.click(within(levels).getByRole("radio", { name: "High" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: "high" },
    ]),
  );
  await waitFor(() =>
    expect(effortPill(view)?.getAttribute("aria-label")).toBe("Thinking: High"),
  );
  expect(saved["conversation-a"]).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
});

test("choosing the effort marked default saves none, so the model's own default follows", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { view, user } = await drawConversation();
  const { levels } = await openEffort(view, user);
  await user.click(
    within(levels).getByRole("radio", { name: "Medium (default)" }),
  );
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: null },
    ]),
  );
});

test("a model whose default effort is unknown offers a way back to it, and it saves none", async () => {
  saved["conversation-a"] = { model: "gpt-6-sol", effort: "high" };
  const { view, user } = await drawConversation();
  const { popup, levels } = await openEffort(view, user);
  expect(
    within(levels)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["Low", "Medium", "High"]);

  await user.click(within(popup).getByRole("button", { name: "Use default" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  await waitFor(() =>
    expect(effortPill(view)?.getAttribute("aria-label")).toBe(
      "Thinking: Default",
    ),
  );
});

test("the arrow keys step through the levels and pick as they go", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user } = await drawConversation();
  const { levels } = await openEffort(view, user);
  // Focus starts on the level in use.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(levels).getByRole("radio", { name: "Medium (default)" }),
    ),
  );
  await user.keyboard("{ArrowRight}");
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: "high" },
    ]),
  );
  // Still open, for the next step.
  expect(view.getByRole("dialog")).toBeTruthy();
});

test("switching to a model that does not take the effort resets it to the model's own", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "xhigh" };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.click(within(popup).getByRole("option", { name: "GPT-6 Sol" }));
  // Sol takes no "xhigh", so none is sent: the server would refuse it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-6 Sol" }),
  ).toBeTruthy();
  expect(saved["conversation-a"]).toEqual({ model: "gpt-6-sol", effort: null });
});

test("switching to a model that takes the effort keeps it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.click(within(popup).getByRole("option", { name: /^GPT-5\.5/ }));
  // GPT-5.5 is OpenBot's own model, so it is saved as null; the effort goes with it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: null, effort: "high" },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-5.5" }),
  ).toBeTruthy();
  expect(effortPill(view)?.getAttribute("aria-label")).toBe("Thinking: High");
});

test("a model that takes no effort shows no thinking pill", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { view, popup } = await openPicker(/^Model: GPT-4o$/);
  expect(effortPill(view)).toBeNull();
  expect(
    within(popup)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["GPT-6.1 Terra", "GPT-6 Sol", "GPT-5.5Default", "GPT-4o"]);
});

test("a search narrows the models", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(within(popup).getByPlaceholderText("Search models"), "sol");
  await waitFor(() =>
    expect(
      within(popup)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["GPT-6 Sol"]),
  );
});

test("a search no model matches says so", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(
    within(popup).getByPlaceholderText("Search models"),
    "nothing like it",
  );
  expect(await within(popup).findByText("No models match.")).toBeTruthy();
});

test("a conversation shows the pick the server holds for it", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("a conversation with no pick shows the default", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null }),
  );
});

test("picking saves to the server, and picking the default saves null", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  await waitFor(() => expect(result.current.saving).toBe(false));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-4o"));

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-4o", effort: null },
    { channelId: "conversation-a", model: null, effort: null },
  ]);
});

test("a saved pick no longer offered shows as the default", async () => {
  saved["conversation-a"] = { model: "gpt-3.5-turbo", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: "high" }),
  );
});

test("a saved effort the model does not take is not shown", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("while there is nothing to pick the server is not asked", async () => {
  const { result } = renderHook(
    () =>
      useConversationModel("conversation-a", {
        ...catalogue,
        choosable: false,
      }),
    { wrapper },
  );
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  await settleReactWork();
  expect(writes).toEqual([]);
});

test("a new conversation's pick is held until it is created, and the defaults ask for nothing", () => {
  const { result } = renderHook(() => useDraftModel(catalogue));
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  expect(result.current.requested).toBeNull();

  act(() => result.current.choose({ model: "gpt-6.1-terra", effort: "high" }));
  expect(result.current.value).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
  expect(result.current.requested).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });

  // The default model with an effort of its own still has something to save.
  act(() => result.current.choose({ model: "gpt-5.5", effort: "low" }));
  expect(result.current.requested).toEqual({ model: null, effort: "low" });

  // An effort the model does not take is dropped, never sent.
  act(() => result.current.choose({ model: "gpt-4o", effort: "low" }));
  expect(result.current.requested).toEqual({ model: "gpt-4o", effort: null });

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  expect(result.current.requested).toBeNull();
});

test("sending waits for the model save and refuses a failed save", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  const write = Promise.withResolvers<void>();
  pendingWrite = write.promise;
  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  let sent = false;
  const send = result.current.beforeSend().then(() => {
    sent = true;
  });
  await settleReactWork();
  expect(sent).toBe(false);
  await act(async () => {
    write.resolve();
    await send;
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
  expect(sent).toBe(true);

  const failed = Promise.withResolvers<void>();
  pendingWrite = failed.promise;
  act(() => result.current.choose({ model: "gpt-6-sol", effort: "high" }));
  const refused = result.current.beforeSend();
  await act(async () => {
    failed.reject(new Error("save failed"));
    await expect(refused).rejects.toThrow("save failed");
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
});

/**
 * A conversation's composer notice and picker, wired as `channel-chat.tsx` wires them, with the
 * catalogue read as it reads it, so the picker follows what the server offers now.
 */
function ConversationWithNotice({
  onReady,
}: {
  onReady: (beforeSend: () => Promise<void>) => void;
}) {
  const models = useQuery(modelCatalogueQueryOptions());
  const run = useConversationModel("conversation-a", models.data);
  onReady(run.beforeSend);
  return (
    <>
      {run.notice ? <p role="status">{run.notice}</p> : null}
      <ModelPicker
        catalogue={models.data}
        onChange={run.choose}
        saving={run.saving}
        value={run.value}
      />
    </>
  );
}

/*
 * A person picks GPT-6 Sol; an admin takes it off the allowlist while their tab stays open. The
 * server runs their next message on the default (the pick is kept for when Sol is allowed again),
 * and the composer has to say so, and the picker has to stop saying Sol. It used to swap silently.
 */
test("a picked model an admin stops allowing is said in the composer when the next message is sent, and the picker follows", async () => {
  saved["conversation-a"] = { model: "gpt-6-sol", effort: null };
  let beforeSend: () => Promise<void> = async () => {};
  const view = render(
    <ConversationWithNotice onReady={(send) => (beforeSend = send)} />,
    { wrapper },
  );
  await view.findByRole("combobox", { name: "Model: GPT-6 Sol" });
  expect(view.queryByRole("status")).toBeNull();

  offered = {
    ...catalogue,
    exposure: "allowed",
    models: catalogue.models.filter((model) => model.id !== "gpt-6-sol"),
  };
  await act(() => beforeSend());
  expect(view.getByRole("status").textContent).toBe(
    "GPT-6 Sol isn't allowed any more, so this conversation now uses GPT-5.5. Pick another model to change it.",
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-5.5" }),
  ).toBeTruthy();
  // Nothing was written: the pick stays on the server for when Sol is allowed again.
  expect(writes).toEqual([]);

  // Allowed again: the kept pick runs again, and there is nothing to say.
  offered = catalogue;
  await act(() => beforeSend());
  await view.findByRole("combobox", { name: "Model: GPT-6 Sol" });
  expect(view.queryByRole("status")).toBeNull();
});

test("a pick changed to the default somewhere else, with the model still offered, says nothing", async () => {
  saved["conversation-a"] = { model: "gpt-6-sol", effort: null };
  let beforeSend: () => Promise<void> = async () => {};
  const view = render(
    <ConversationWithNotice onReady={(send) => (beforeSend = send)} />,
    { wrapper },
  );
  await view.findByRole("combobox", { name: "Model: GPT-6 Sol" });
  // The same person picked the default in another tab.
  saved["conversation-a"] = { model: null, effort: null };
  await act(() => beforeSend());
  await view.findByRole("combobox", { name: /^Model: GPT-5\.5/ });
  expect(view.queryByRole("status")).toBeNull();

  // And picking the default here says nothing either.
  saved["conversation-a"] = { model: "gpt-6-sol", effort: null };
  await act(() => beforeSend());
  await view.findByRole("combobox", { name: "Model: GPT-6 Sol" });
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name: "Model: GPT-6 Sol" }));
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: /^GPT-5\.5/ }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await act(() => beforeSend());
  expect(view.queryByRole("status")).toBeNull();
});

/**
 * The picker inside a composer, as `composer.tsx` lays it out: the message box above, the picker
 * in the controls under it.
 */
function InComposer() {
  return (
    <div data-slot="composer">
      <div data-slot="composer-input">
        {/* biome-ignore lint/a11y/useSemanticElements: the composer's message box is this. */}
        <div
          aria-label="Message"
          aria-multiline="true"
          contentEditable
          role="textbox"
          suppressContentEditableWarning
          tabIndex={0}
        />
      </div>
      <Conversation />
    </div>
  );
}

/*
 * Found on Windows by two testers: picking a model left the popup open, and the next click, meant
 * for the message box, landed on another model in the list. Both ended up on a model they never
 * chose. Picking any model now closes the popup into the message box; efforts have their own pill.
 */
test("picking a model closes the popup and puts the person back in the message box", async () => {
  for (const [model, label] of [
    ["gpt-4o", "GPT-4o"],
    ["gpt-6-sol", "GPT-6 Sol"],
  ] as const) {
    saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
    writes = [];
    const view = render(<InComposer />, { wrapper });
    const user = userEvent.setup({ document });
    await user.click(
      await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ }),
    );
    const popup = await view.findByRole("dialog");
    await user.click(within(popup).getByRole("option", { name: label }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    const message = view.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(document.activeElement).toBe(message));
    // The next click goes to the message box: nothing else is picked.
    await user.click(message);
    await act(async () => {});
    expect(writes).toEqual([
      { channelId: "conversation-a", model, effort: null },
    ]);
    cleanup();
    queryClient.clear();
  }
});

test("Esc and a click outside close the popup without picking", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  const trigger = await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ });
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.click(view.getByRole("textbox", { name: "Message" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);
});

test("picking a model that takes no effort closes the popup", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.click(within(popup).getByRole("option", { name: "GPT-4o" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("renders provider section headers for all connected providers with the default provider first", async () => {
  const multiProviderCatalogue: ModelCatalogue = {
    provider: "google",
    source: "google",
    exposure: "all",
    default: "gemini-2.5-flash",
    choosable: true,
    models: [
      {
        id: "anthropic/claude-sonnet-4-5",
        label: "Claude Sonnet 4.5",
        provider: "anthropic",
        providerLabel: "Anthropic",
        vendor: "anthropic",
        efforts: ["low", "medium", "high"],
      },
      {
        id: "gemini-2.5-flash",
        label: "Gemini 2.5 Flash",
        provider: "google",
        providerLabel: "Google Gemini",
        vendor: "google",
        efforts: ["low", "medium", "high"],
      },
      {
        id: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        provider: "google",
        providerLabel: "Google Gemini",
        vendor: "google",
      },
      {
        id: "openai/gpt-5",
        label: "GPT-5",
        provider: "openai",
        providerLabel: "OpenAI",
        vendor: "openai",
      },
      {
        id: "opencode/big-pickle",
        label: "Big Pickle",
        provider: "opencode",
        providerLabel: "OpenCode",
      },
    ],
  };

  const picked: Array<{ model: string; effort: string | null }> = [];
  const view = render(
    <ModelPicker
      catalogue={multiProviderCatalogue}
      onChange={(next) => picked.push(next)}
      value={{ model: "gemini-2.5-flash", effort: null }}
    />,
  );
  const user = userEvent.setup({ document });
  await user.click(
    view.getByRole("combobox", { name: "Model: Gemini 2.5 Flash" }),
  );
  const popup = await view.findByRole("dialog");

  const sections = Array.from(
    popup.querySelectorAll<HTMLElement>("[data-provider-section]"),
  );
  // Active/default provider (Google Gemini) always renders first, followed by other connected providers.
  expect(
    sections.map((el) => el.getAttribute("data-provider-section")),
  ).toEqual(["google", "anthropic", "openai", "opencode"]);
  expect(within(popup).getByText("Google Gemini")).toBeTruthy();
  expect(within(popup).getByText("Anthropic")).toBeTruthy();
  expect(within(popup).getByText("OpenAI")).toBeTruthy();
  expect(within(popup).getByText("OpenCode")).toBeTruthy();

  // Searching by provider name narrows down to that provider's models.
  await user.type(
    within(popup).getByPlaceholderText("Search models"),
    "Anthropic",
  );
  await waitFor(() =>
    expect(
      within(popup)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Claude Sonnet 4.5"]),
  );

  // Picking a model from another connected provider passes its provider-qualified ID.
  await user.click(
    within(popup).getByRole("option", { name: "Claude Sonnet 4.5" }),
  );
  expect(picked).toEqual([
    { model: "anthropic/claude-sonnet-4-5", effort: null },
  ]);
});
