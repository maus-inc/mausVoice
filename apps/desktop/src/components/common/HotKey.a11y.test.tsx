// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { HotKey } from "./HotKey";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

it("keeps the accessible shortcut value from extending a scroll container", () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(HotKey, {
            ariaLabel: "Dictation shortcut",
            value: ["Alt", "Space"],
          }),
        ),
      ),
    );

    const recorder = container.querySelector<HTMLElement>('[role="textbox"]');
    if (!recorder) throw new Error("Expected the shortcut recorder");
    const descriptionId = recorder.getAttribute("aria-describedby");
    if (!descriptionId) throw new Error("Expected an accessible description");
    const description = document.getElementById(descriptionId);
    const hiddenDescription = description?.firstElementChild;
    if (!hiddenDescription) throw new Error("Expected the hidden description");
    expect(hiddenDescription.textContent).toBe("⌥ + Space");

    // jsdom cannot measure scrollable overflow. These are the properties that
    // keep the clipped, absolutely positioned description inside its recorder.
    // In MUI sx, numeric width/height 1 means 100%, not the required 1px.
    const style = getComputedStyle(hiddenDescription);
    expect(style.position).toBe("absolute");
    expect(style.top).toBe("0px");
    expect(style.left).toBe("0px");
    expect(style.width).toBe("1px");
    expect(style.height).toBe("1px");
    expect(style.overflow).toBe("hidden");
    expect(style.clipPath).toBe("inset(50%)");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
