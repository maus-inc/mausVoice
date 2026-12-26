// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../actions/user.actions", () => ({
  setPreferredMicrophone: mocks.save,
}));
vi.mock("../../hooks/user.hooks", () => ({
  useMyPreferredMicrophone: () => null,
}));
vi.mock("../microphone/MicrophoneSelector", () => ({
  MicrophoneSelector: ({
    onChange,
    disabled,
  }: {
    onChange: (value: string) => void;
    disabled: boolean;
  }) =>
    createElement(
      "button",
      { onClick: () => onChange("External microphone"), disabled },
      "Select microphone",
    ),
}));
vi.mock("../microphone/MicrophoneTester", () => ({
  MicrophoneTester: ({ disabled }: { disabled?: boolean }) =>
    createElement("button", { disabled }, "Finish test"),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { MicrophoneDialog } from "./MicrophoneDialog";

ensureUiHarness();
it("keeps an unconfirmed warning across later edits and acknowledgements", async () => {
  let reject!: (error: Error) => void;
  mocks.save.mockReset().mockImplementationOnce(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  mocks.save.mockResolvedValue(undefined);
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.microphoneDialogOpen = true;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(MicrophoneDialog),
        ),
      ),
    );
    act(() => button("Select microphone").click());
    const saveButton = button("Save changes");
    act(() => {
      saveButton.focus();
      saveButton.click();
      saveButton.click();
      button("Close").click();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.microphoneDialogOpen).toBe(true);
    expect(button("Close").hasAttribute("disabled")).toBe(true);
    expect(button("Finish test").hasAttribute("disabled")).toBe(false);
    expect(saveButton.disabled).toBe(false);
    expect(saveButton.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(saveButton);
    expect(button("Save changes").getAttribute("aria-busy")).toBe("true");
    expect(
      button("Save changes").querySelector('[role="progressbar"]'),
    ).not.toBeNull();
    const content = requireElement(
      document.querySelector<HTMLElement>(".MuiDialogContent-root"),
      "dialog content",
    );
    const rect = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect;
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue(rect(100, 200));
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("role") === "alert"
          ? rect(230, 270)
          : rect(0, 0);
      });
    await act(async () => {
      reject(new Error("failed"));
    });
    expect(content.scrollTop).toBe(0);
    bounds.mockRestore();
    expect(document.body.textContent).toContain(
      "The microphone preference could not be confirmed",
    );
    const saveAlert = requireElement(
      document.querySelector<HTMLElement>('[role="alert"]'),
      "save error",
    );
    expect(saveAlert.closest(".MuiDialogActions-root")).not.toBeNull();
    expect(saveAlert.tabIndex).toBe(0);
    expect(document.activeElement).toBe(saveButton);
    expect(saveButton.getAttribute("aria-disabled")).toBeNull();
    let resolve!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    act(() => button("Save changes").click());
    act(() => button("Finish test").focus());
    content.scrollTop = 10;
    const movedBounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("role") === "alert"
          ? rect(230, 270)
          : rect(0, 0);
      });
    await act(async () => {
      resolve();
    });
    expect(content.scrollTop).toBe(10);
    expect(document.activeElement).toBe(button("Finish test"));
    movedBounds.mockRestore();
    expect(mocks.save).toHaveBeenCalledTimes(2);
    // Result feedback lives beside the action; it must not scroll the content
    // while the user is working in the tester.
    expect(button("Save changes").getAttribute("aria-busy")).toBeNull();
    expect(document.body.textContent).toContain(
      "The microphone preference could not be confirmed",
    );
    expect(content.scrollTop).toBe(10);

    act(() => button("Select microphone").click());
    let finish!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          finish = done;
        }),
    );
    act(() => {
      saveButton.focus();
      saveButton.click();
    });
    await act(async () => finish());
    expect(saveButton.disabled).toBe(true);
    expect(document.activeElement).toBe(button("Close"));
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "The microphone preference could not be confirmed",
    );
    act(() => button("Select microphone").click());
    expect(document.querySelector('[role="status"]')).toBeNull();

    let failAfterMove!: (error: Error) => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>((_, fail) => {
          failAfterMove = fail;
        }),
    );
    act(() => button("Save changes").click());
    act(() => button("Finish test").focus());
    content.scrollTop = 10;
    await act(async () => failAfterMove(new Error("failed")));
    expect(document.activeElement).toBe(button("Finish test"));
    expect(content.scrollTop).toBe(10);
    expect(
      document
        .querySelector('[role="alert"]')
        ?.closest(".MuiDialogActions-root"),
    ).not.toBeNull();
    act(() => button("Close").click());
    expect(getAppState().settings.microphoneDialogOpen).toBe(false);
    act(() =>
      produceAppState((draft) => {
        draft.settings.microphoneDialogOpen = true;
      }),
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "The microphone preference could not be confirmed",
    );
    expect(document.querySelector('[role="status"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["success", "failure"] as const)(
  "reports an earlier %s outside a reopened dialog",
  async (result) => {
    const { toast } = await import("sonner");
    const notify = vi
      .spyOn(toast, result === "success" ? "success" : "error")
      .mockImplementation(() => "fixture");
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    mocks.save.mockReset().mockImplementationOnce(
      () =>
        new Promise<void>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.microphoneDialogOpen = true;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const button = (text: string) =>
      requireElement(
        [...document.querySelectorAll("button")].find(
          (element) => element.textContent?.trim() === text,
        ),
        text,
      );
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(MicrophoneDialog),
          ),
        ),
      );
      act(() => button("Select microphone").click());
      act(() => button("Save changes").click());
      act(() =>
        produceAppState((draft) => {
          draft.settings.microphoneDialogOpen = false;
        }),
      );
      act(() =>
        produceAppState((draft) => {
          draft.settings.microphoneDialogOpen = true;
        }),
      );
      await act(async () => {
        if (result === "success") resolve();
        else reject(new Error("synthetic failure"));
      });
      expect(notify).toHaveBeenCalledOnce();
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.querySelector('[role="status"]')).toBeNull();
      if (result === "failure") {
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
          "The microphone preference could not be confirmed",
        );
      } else {
        expect(dialog.querySelector('[role="alert"]')).toBeNull();
      }
      expect(getAppState().settings.microphoneDialogOpen).toBe(true);
    } finally {
      act(() => root.unmount());
      container.remove();
      notify.mockRestore();
    }
  },
);
