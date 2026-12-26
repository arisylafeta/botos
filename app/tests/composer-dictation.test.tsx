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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import * as recording from "@/lib/dictation/recording";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

for (const variant of ["compact", "default"] as const) {
  for (const action of [
    "stop",
    "send",
    "retry-send",
    "failed-send",
    "cancel",
  ] as const) {
    test(`${variant} dictation: ${action} preserves the draft and follows the selected action`, async () => {
      queryClient.setQueryData(deploymentKeys.capabilities(), {
        generativeUi: true,
        transcription: true,
      });
      const audio = new Blob(["recording"], { type: "audio/webm" });
      const supported = spyOn(recording, "recordingSupported").mockReturnValue(
        true,
      );
      const start = spyOn(recording, "startRecording").mockResolvedValue({
        finish: async () => audio,
        cancel() {},
      });
      const result = Promise.withResolvers<string>();
      let attempts = 0;
      const transcribe = spyOn(
        recording,
        "transcribeRecording",
      ).mockImplementation(() => {
        if (action === "retry-send" && attempts++ === 0)
          return Promise.reject(new Error("Please retry transcription"));
        return result.promise;
      });
      const sent: string[] = [];
      try {
        const view = render(
          <Composer
            compact={variant === "compact"}
            initialValue="Existing draft"
            onSubmit={(draft) => {
              sent.push(draft.text);
              if (action === "failed-send")
                throw new Error("Agent unavailable");
            }}
          />,
        );
        fireEvent.click(
          view.getByRole("button", { name: "Dictate a message" }),
        );
        await waitFor(() => expect(view.getByText("Listening")).toBeDefined());
        expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();
        expect(
          view.queryByRole("button", { name: "Dictate a message" }),
        ).toBeNull();
        expect(
          view.getByRole("img", { name: "Live audio waveform" }),
        ).toBeDefined();
        const form = view.container.querySelector("form");
        if (!form) throw new Error("Missing composer form");
        fireEvent.submit(form);
        expect(sent).toEqual([]);
        if (action === "cancel") {
          fireEvent.click(
            view.getByRole("button", { name: "Cancel dictation" }),
          );
          await waitFor(() =>
            expect(
              view.getByRole("textbox", { name: "Message" }).textContent,
            ).toBe("Existing draft"),
          );
          expect(transcribe).not.toHaveBeenCalled();
          expect(sent).toEqual([]);
          return;
        }
        fireEvent.click(
          view.getByRole("button", {
            name:
              action === "stop" ? "Stop and transcribe" : "Transcribe and send",
          }),
        );
        await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
        if (action === "retry-send") {
          await waitFor(() =>
            expect(view.getByRole("alert").textContent).toContain(
              "Please retry",
            ),
          );
          expect(sent).toEqual([]);
          fireEvent.click(view.getByRole("button", { name: "Retry" }));
          await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(2));
        }
        fireEvent.submit(form);
        expect(sent).toEqual([]);
        await act(async () => {
          result.resolve("dictated words");
          await result.promise;
        });
        if (action === "stop" || action === "failed-send") {
          await waitFor(() =>
            expect(
              view.getByRole("textbox", { name: "Message" }).textContent,
            ).toContain("Existing draft dictated words"),
          );
        }
        if (action === "stop") {
          expect(sent).toEqual([]);
          fireEvent.submit(form);
        }
        await waitFor(() =>
          expect(sent).toEqual(["Existing draft dictated words"]),
        );
      } finally {
        cleanup();
        supported.mockRestore();
        start.mockRestore();
        transcribe.mockRestore();
      }
    });
  }
}

for (const variant of ["compact", "default"] as const) {
  test(`${variant} composer: shows Live Voice when empty, switches to Send when typing, and keeps Mic visible`, async () => {
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      transcription: true,
    });
    const supported = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const onStart = mock(() => {});
    const user = userEvent.setup({ document });
    try {
      const view = render(
        <Composer
          compact={variant === "compact"}
          onSubmit={() => {}}
          voiceCall={{ active: false, supported: true, onStart }}
        />,
      );

      const rightControls = view.container.querySelector("[data-composer-mic]");
      if (!rightControls) throw new Error("Missing right controls group");

      // Empty composer: Mic + Live Voice only (2 crisp controls, no Send button).
      expect(rightControls.querySelectorAll("button").length).toBe(2);
      expect(
        view.getByRole("button", { name: "Dictate a message" }),
      ).toBeDefined();
      const voiceBtn = view.getByRole("button", { name: "Start voice chat" });
      expect(voiceBtn).toBeDefined();
      expect(view.container.querySelector('[data-slot="composer-send"]')).toBe(
        null,
      );

      await user.click(voiceBtn);
      expect(onStart).toHaveBeenCalledTimes(1);

      // Typing switches the primary circle from Live Voice to Send while Mic stays visible.
      const textbox = view.getByRole("textbox", { name: "Message" });
      await user.click(textbox);
      await user.type(textbox, "Hello");

      await waitFor(() => {
        expect(
          view.queryByRole("button", { name: "Start voice chat" }),
        ).toBeNull();
        const sendBtn = view.container.querySelector(
          '[data-slot="composer-send"]',
        ) as HTMLButtonElement | null;
        expect(sendBtn).not.toBeNull();
        expect(sendBtn?.disabled).toBe(false);
      });
      expect(rightControls.querySelectorAll("button").length).toBe(2);
      expect(
        view.getByRole("button", { name: "Dictate a message" }),
      ).toBeDefined();

      // When stoppable with onQueue and typed text, Queue message wins so follow-ups can be parked; clearing brings Stop back.
      view.rerender(
        <Composer
          compact={variant === "compact"}
          onQueue={() => {}}
          onStop={() => {}}
          onSubmit={() => {}}
          pending
          stoppable
          voiceCall={{ active: false, supported: true, onStart }}
        />,
      );
      await waitFor(() => {
        expect(
          view.getByRole("button", { name: "Queue message" }),
        ).toBeDefined();
      });

      await user.clear(textbox);
      await waitFor(() => {
        expect(
          view.container.querySelector('[data-slot="composer-stop"]'),
        ).not.toBeNull();
        expect(
          view.queryByRole("button", { name: "Start voice chat" }),
        ).toBeNull();
      });

      // Active voice call shows "Show voice call" when empty, and switches to Send when typing.
      view.rerender(
        <Composer
          compact={variant === "compact"}
          onSubmit={() => {}}
          voiceCall={{ active: true, supported: true, onStart }}
        />,
      );
      await waitFor(() => {
        expect(
          view.getByRole("button", { name: "Show voice call" }),
        ).toBeDefined();
      });
      await user.type(textbox, "Draft during call");
      await waitFor(() => {
        expect(
          view.queryByRole("button", { name: "Show voice call" }),
        ).toBeNull();
        expect(
          view.getByRole("button", { name: "Send message" }),
        ).toBeDefined();
      });

      // Non-empty unsent draft (even when disabled) must NOT show Live Voice.
      view.rerender(
        <Composer
          compact={variant === "compact"}
          disabled
          onSubmit={() => {}}
          voiceCall={{ active: false, supported: true, onStart }}
        />,
      );
      await waitFor(() => {
        expect(
          view.queryByRole("button", { name: "Start voice chat" }),
        ).toBeNull();
        expect(
          view.container.querySelector('[data-slot="composer-send"]'),
        ).not.toBeNull();
      });
    } finally {
      cleanup();
      supported.mockRestore();
    }
  });
}
