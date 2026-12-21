// @vitest-environment jsdom
import { act, createElement } from "react";
import { Dialog } from "@mui/material";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";

vi.mock("@tauri-apps/api/app", () => ({
  getIdentifier: async () => "preview",
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import en from "../../i18n/locales/en.json";
import { createPreviewScenario } from "../../preview/scenarios";
import { produceAppState, setAppState, useAppStore } from "../../store";
import { AppHeader } from "./Header";

ensureUiHarness();

describe("AppHeader", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("bounds an unusually long profile name without losing its accessible text", async () => {
    const snapshot = createPreviewScenario("populated");
    const name = "Alexandria" + "a".repeat(100);
    const user =
      snapshot.state.userById[Object.keys(snapshot.state.userById)[0]];
    user.name = name;
    setAppState(snapshot.state, true);
    await act(async () =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(AppHeader),
        ),
      ),
    );
    const text = requireElement(
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.includes(name))
        ?.querySelector(".MuiTypography-noWrap"),
      "the bounded name",
    );
    const button = requireElement(
      text.closest("button"),
      "the profile menu button",
    );
    expect(text.textContent).toBe(name);
    expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(button).maxWidth).toBe("320px");
  });
  it("names the profile menu and hands focus to and back from its dialog", async () => {
    const snapshot = createPreviewScenario("populated");
    setAppState(snapshot.state, true);
    let focusWhenOpened: Element | null = null;
    const ProfileFixture = () => {
      const open = useAppStore((state) => state.settings.profileDialogOpen);
      if (open && !focusWhenOpened) focusWhenOpened = document.activeElement;
      return createElement(
        Dialog,
        {
          open,
          onClose: () =>
            produceAppState((draft) => {
              draft.settings.profileDialogOpen = false;
            }),
        },
        createElement(
          "button",
          {
            onClick: () =>
              produceAppState((draft) => {
                draft.settings.profileDialogOpen = false;
              }),
          },
          "Close profile",
        ),
      );
    };
    await act(async () =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(AppHeader),
          createElement(ProfileFixture),
        ),
      ),
    );
    const trigger = requireElement(
      [...container.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-haspopup") === "menu",
      ),
      "profile menu trigger",
    );
    await act(async () => {
      trigger.focus();
      trigger.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    const menu = requireElement(
      document.querySelector<HTMLElement>('[role="menu"]'),
      "profile menu",
    );
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(trigger.id).not.toBe("");
    expect(trigger.getAttribute("aria-label")).toBe("My profile");
    expect(trigger.getAttribute("title")).toBe("My profile");
    const action = requireElement(
      menu.querySelector<HTMLElement>('[role="menuitem"]'),
      "profile action",
    );
    await act(async () => {
      action.focus();
      action.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(focusWhenOpened).toBe(trigger);
    const dialog = requireElement(
      document.querySelector<HTMLElement>('[role="dialog"]'),
      "profile dialog",
    );
    await act(async () => {
      dialog.querySelector("button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(document.activeElement).toBe(trigger);
  });
});
