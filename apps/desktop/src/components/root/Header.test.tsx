// @vitest-environment jsdom
import { act, createElement } from "react";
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
import { getAppState, setAppState } from "../../store";
import { ProfileDialog } from "../settings/ProfileDialog";
import { AppHeader } from "./Header";

ensureUiHarness();

describe("AppHeader", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (node: React.ReactNode) =>
    act(async () =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement("div", null, node),
        ),
      ),
    );

  const renderHeader = () => render(createElement(AppHeader));

  /** The header plus the dialog the app mounts beside it in `RootDialogs`. */
  const renderHeaderAndProfile = () =>
    render(
      createElement(
        "div",
        null,
        createElement(AppHeader),
        createElement(ProfileDialog),
      ),
    );

  const profileButton = () =>
    requireElement(
      [...container.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-haspopup") === "dialog",
      ),
      "the profile button",
    );

  const dialog = () =>
    document.querySelector<HTMLElement>('[role="dialog"]') ?? null;

  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (predicate()) {
        return;
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    throw new Error("the condition never became true");
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    setAppState(createPreviewScenario("populated").state, true);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("bounds an unusually long profile name without losing its accessible text", async () => {
    const name = "Alexandria" + "a".repeat(100);
    const snapshot = createPreviewScenario("populated");
    const user =
      snapshot.state.userById[Object.keys(snapshot.state.userById)[0]];
    user.name = name;
    setAppState(snapshot.state, true);
    await renderHeader();
    const text = requireElement(
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.includes(name))
        ?.querySelector(".MuiTypography-noWrap"),
      "the bounded name",
    );
    const button = requireElement(text.closest("button"), "the profile button");
    expect(text.textContent).toBe(name);
    expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(button).maxWidth).toBe("320px");
  });

  it("opens My Profile on one click, with no menu in between", async () => {
    await renderHeaderAndProfile();
    expect(dialog()).toBeNull();

    act(() => profileButton().click());

    expect(getAppState().settings.profileDialogOpen).toBe(true);
    expect(dialog()?.textContent).toContain("Edit profile");
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("keeps the header control a dialog trigger rather than a menu button", async () => {
    await renderHeader();
    const button = profileButton();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("aria-expanded")).toBeNull();
    // A native button is tabbable, and that is what keeps the dialog reachable
    // from the keyboard now that no menu owns the focus move.
    expect(button.tabIndex).toBe(0);
  });

  it("names the action without reading the avatar initials", async () => {
    await renderHeader();
    const button = profileButton();
    const decorativeAvatar = requireElement(
      button.querySelector('[aria-hidden="true"]'),
      "the decorative avatar",
    );
    expect(decorativeAvatar.querySelector(".MuiAvatar-root")).not.toBeNull();
    expect(button.textContent).toContain("Edit profile");
  });

  it("returns focus to the header control when the dialog closes", async () => {
    await renderHeaderAndProfile();
    const button = profileButton();
    // jsdom's `click()` does not move focus the way a real pointer press does,
    // and MUI restores focus to whatever held it when the dialog opened.
    act(() => {
      button.focus();
      button.click();
    });
    const openDialog = requireElement(dialog(), "the profile dialog");

    act(() => {
      openDialog.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    await waitFor(() => dialog() === null);
    expect(document.activeElement).toBe(button);
  });
});
