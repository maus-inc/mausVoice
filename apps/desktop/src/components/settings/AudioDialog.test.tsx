// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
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
});
