// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { interactionFeedback } from "../../../test/helpers/interaction-feedback";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { GettingStartedList } from "./GettingStartedList";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("makes checklist guidance available to keyboard and assistive technology", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.supportsAppDetection = true;
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(GettingStartedList),
        ),
      ),
    );
    const info = host.querySelector<HTMLButtonElement>(
      'button[aria-label="More information about Use mausVoice in 3 different apps"]',
    )!;
    expect(info).not.toBeNull();
    expect(info.tabIndex).toBe(0);
    const progress = host.querySelector<HTMLElement>('[role="progressbar"]');
    expect(progress).not.toBeNull();
    const progressNameReferences = progress
      ?.getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim());
    expect(progressNameReferences).toEqual(["Getting started", "0 of 3"]);
    expect(progress?.getAttribute("aria-valuenow")).toBe("0");
    expect(interactionFeedback(info, ":hover")?.backgroundColor).toBeTruthy();
    expect(interactionFeedback(info, ":active")?.backgroundColor).toBeTruthy();
    expect(interactionFeedback(info, ":active")?.transform).toBe("scale(0.94)");
    vi.useFakeTimers();
    act(() => info.focus());
    expect(document.activeElement).toBe(info);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain(
      "Dictate text into 3 different applications",
    );
    expect(info.getAttribute("aria-describedby")).toBe(tooltip?.id);
    expect(info.getAttribute("aria-label")).not.toBe(tooltip?.textContent);
    act(() => {
      info.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      info.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(info.getAttribute("aria-describedby")).toBe(tooltip?.id);
    act(() => info.blur());
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(info.getAttribute("aria-describedby")).toBeNull();
    act(() =>
      info.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(info.getAttribute("aria-describedby")).not.toBeNull();
    act(() =>
      info.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(info.getAttribute("aria-describedby")).toBeNull();
    act(() => info.click());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "Dictate text into 3 different applications",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
