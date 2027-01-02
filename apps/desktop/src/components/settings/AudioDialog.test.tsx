// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as userActions from "../../actions/user.actions";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { createDefaultPreferences } from "../../actions/user-actions-core";
import * as userUtils from "../../utils/user.utils";
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { AudioDialog } from "./AudioDialog";

ensureUiHarness();

afterEach(() => setAppState(structuredClone(INITIAL_APP_STATE), true));

describe("AudioDialog", () => {
  it("keeps the explanation and value visible when the click slider is disabled", () => {
    const getUser = vi.spyOn(userUtils, "getMyUser").mockReturnValue({
      playInteractionChime: false,
      interactionFeedbackVolume: 0.35,
    } as NonNullable<ReturnType<typeof userUtils.getMyUser>>);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.audioDialogOpen = true;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(AudioDialog),
          ),
        ),
      );
      const slider = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[type="range"]',
      )!;
      expect(slider.disabled).toBe(true);
      const heading = document.getElementById(
        slider.getAttribute("aria-labelledby")!,
      )!;
      expect(heading.textContent).toBe("Pill click volume");
      const readout = heading.nextElementSibling as HTMLElement;
      const sliderRoot = heading.parentElement!.parentElement!;
      const description = document.getElementById(
        slider.getAttribute("aria-describedby")!,
      )!;
      expect(sliderRoot.contains(description)).toBe(true);
      expect(readout.textContent).toBe("35%");
      expect(description.textContent).toContain("Lower the volume");
      for (const element of [heading, readout, description]) {
        for (
          let node: HTMLElement | null = element;
          node;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          expect(style.display).not.toBe("none");
          expect(style.visibility).not.toBe("hidden");
          expect(style.opacity === "" || Number(style.opacity) === 1).toBe(
            true,
          );
          if (node.getAttribute("role") === "dialog") break;
        }
      }
    } finally {
      act(() => root.unmount());
      container.remove();
      getUser.mockRestore();
    }
  });
  it("associates the interaction feedback switch with its title and description", () => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.audioDialogOpen = true;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(AudioDialog),
          ),
        ),
      );
      const input = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[type="checkbox"]',
      );
      // Each slider is named by its own visible heading, so the spoken name and
      // the drawn name cannot drift apart.
      const namedSlider = (heading: string) => {
        const input = [
          ...document.querySelectorAll<HTMLInputElement>(
            '[role="dialog"] .MuiSlider-root input[type="range"]',
          ),
        ].find(
          (el) =>
            document.getElementById(el.getAttribute("aria-labelledby") ?? "")
              ?.textContent === heading,
        );
        return input;
      };
      expect(
        namedSlider("Pill click volume")?.getAttribute("aria-valuetext"),
      ).toBe("35%");
      expect(
        namedSlider("Dim audio while dictating")?.getAttribute(
          "aria-valuetext",
        ),
      ).toBe("100%");
      expect(input).not.toBeNull();
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const region = dialog.querySelector<HTMLElement>('[role="group"]')!;
      expect(region.tabIndex).toBe(0);
      expect(region.getAttribute("aria-labelledby")).toBe(
        dialog.getAttribute("aria-labelledby"),
      );
      const content = document.querySelector<HTMLElement>(
        '[role="dialog"] .MuiDialogContent-root',
      );
      expect(content && getComputedStyle(content).minWidth).toBe(
        "min(360px, 100%)",
      );
      expect(
        document.getElementById(input?.getAttribute("aria-labelledby") ?? "")
          ?.textContent,
      ).toBe("Interaction feedback");
      expect(
        document.getElementById(input?.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toContain("Play a short haptic-style click");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("commits keyboard adjustments to the matching audio preference", async () => {
    let currentUser = {
      playInteractionChime: true,
      interactionFeedbackVolume: 0.35,
    } as NonNullable<ReturnType<typeof userUtils.getMyUser>>;
    const getUser = vi
      .spyOn(userUtils, "getMyUser")
      .mockImplementation(() => currentUser);
    const feedbackCommit = vi
      .spyOn(userActions, "setInteractionFeedbackVolume")
      .mockImplementation(async (volume) => {
        currentUser = { ...currentUser, interactionFeedbackVolume: volume };
        // Notify the subscribed dialog that its user value changed.
        setAppState((state) => ({ ...state }));
      });
    const dimCommit = vi
      .spyOn(userActions, "setDictationAudioDim")
      .mockImplementation(async (volume) => {
        setAppState((state) => ({
          ...state,
          userPrefs: {
            ...(state.userPrefs ?? createDefaultPreferences()),
            dictationAudioDim: volume,
          },
        }));
      });
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    setAppState((state) => ({
      ...state,
      userPrefs: {
        ...createDefaultPreferences(),
        dictationAudioDim: 1,
      },
    }));
    produceAppState((draft) => {
      draft.settings.audioDialogOpen = true;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(AudioDialog),
          ),
        ),
      );
      const sliderFor = (title: string): HTMLInputElement => {
        const slider = [
          ...document.querySelectorAll<HTMLInputElement>(
            '[role="dialog"] .MuiSlider-root input[type="range"]',
          ),
        ].find(
          (candidate) =>
            document.getElementById(
              candidate.getAttribute("aria-labelledby") ?? "",
            )?.textContent === title,
        );
        expect(slider, `missing slider labelled ${title}`).toBeDefined();
        return slider!;
      };
      const press = async (slider: HTMLInputElement, key: string) => {
        await act(async () => {
          slider.focus();
          slider.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true }),
          );
          await Promise.resolve();
        });
      };

      const clickVolume = sliderFor("Pill click volume");
      const audioDim = sliderFor("Dim audio while dictating");
      expect(clickVolume.value).toBe("0.35");
      expect(audioDim.value).toBe("1");

      await press(clickVolume, "ArrowRight");
      await press(audioDim, "ArrowLeft");

      expect(feedbackCommit).toHaveBeenCalledExactlyOnceWith(0.4);
      expect(dimCommit).toHaveBeenCalledExactlyOnceWith(0.95);
      expect(clickVolume.value).toBe("0.4");
      expect(clickVolume.getAttribute("aria-valuetext")).toBe("40%");
      expect(audioDim.value).toBe("0.95");
      expect(audioDim.getAttribute("aria-valuetext")).toBe("95%");
      expect(
        document.getElementById(clickVolume.getAttribute("aria-labelledby")!)
          ?.nextElementSibling?.textContent,
      ).toBe("40%");
      expect(
        document.getElementById(audioDim.getAttribute("aria-labelledby")!)
          ?.nextElementSibling?.textContent,
      ).toBe("95%");
    } finally {
      act(() => root.unmount());
      container.remove();
      feedbackCommit.mockRestore();
      dimCommit.mockRestore();
      getUser.mockRestore();
    }
  });

  it("offers one control named Close and names itself from the title alone", () => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.audioDialogOpen = true;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(AudioDialog),
          ),
        ),
      );
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const closeControls = [...dialog.querySelectorAll("button")].filter(
        (node) =>
          (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() ===
          "Close",
      );
      expect(closeControls).toHaveLength(1);
      const titleId = dialog.getAttribute("aria-labelledby")!;
      expect(document.getElementById(titleId)?.textContent).toBe("Audio");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
