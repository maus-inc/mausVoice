// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { AppKeybindingsDialog } from "./AppKeybindingsDialog";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => setAppState(structuredClone(INITIAL_APP_STATE), true));

it("names default and per-app insertion controls, including the typing branches", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.appKeybindingsDialogOpen = true;
  state.appTargetById = {
    slack: {
      id: "slack",
      name: "Slack",
      createdAt: "2026-01-01",
      toneId: null,
      iconPath: null,
      pasteKeybind: null,
      insertionMethod: "type",
      typingSpeedMs: 8,
    },
    notion: {
      id: "notion",
      name: "Notion",
      createdAt: "2026-01-01",
      toneId: null,
      iconPath: null,
      pasteKeybind: null,
      insertionMethod: "paste",
      typingSpeedMs: null,
    },
  };
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <AppKeybindingsDialog />
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe(
      "Text insertion options",
    );
    const names = [...dialog.querySelectorAll('[role="combobox"]')].map((e) =>
      e.getAttribute("aria-label"),
    );
    // jsdom does not apply media queries, so inspect the MUI-emitted rules for
    // each actual row; browser checks cover the resulting layout at each size.
    const paragraphs = [...dialog.querySelectorAll("p")];
    const label = (text: string) =>
      paragraphs.find((element) => element.textContent === text)!;
    const pasteControl = dialog.querySelector(
      '[role="combobox"][aria-label="Paste binding for Notion"]',
    )!;
    const rows = [
      label("Default insertion method").parentElement!.parentElement!,
      label("Default paste binding").parentElement!.parentElement!,
      label("Notion").parentElement!.parentElement!,
      pasteControl.parentElement!.parentElement!,
    ];
    for (const row of rows) {
      const rules = [...document.styleSheets].flatMap((sheet) =>
        [...sheet.cssRules].flatMap((rule) =>
          rule instanceof CSSMediaRule
            ? [...rule.cssRules]
                .filter(
                  (child): child is CSSStyleRule =>
                    child instanceof CSSStyleRule &&
                    row.matches(child.selectorText),
                )
                .map((child) => ({
                  media: rule.conditionText,
                  direction: child.style.flexDirection,
                }))
            : [],
        ),
      );
      expect(rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            media: "(min-width:0px)",
            direction: "column",
          }),
          expect.objectContaining({
            media: "(min-width:600px)",
            direction: "row",
          }),
        ]),
      );
    }
    expect(names).toEqual([
      "Default insertion method",
      "Default paste binding",
      "Insertion method for Notion",
      "Paste binding for Notion",
      "Insertion method for Slack",
    ]);

    const openAndCheckListboxName = async (accessibleName: string) => {
      const select = dialog.querySelector<HTMLElement>(
        `[role="combobox"][aria-label="${accessibleName}"]`,
      )!;
      act(() => {
        select.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
      });
      const listbox = document.querySelector<HTMLElement>("[role='listbox']")!;
      expect(listbox.getAttribute("aria-label")).toBe(accessibleName);
      await act(async () => {
        listbox.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      expect(document.querySelector("[role='listbox']")).toBeNull();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    };
    await openAndCheckListboxName("Default insertion method");
    await openAndCheckListboxName("Default paste binding");
    await openAndCheckListboxName("Insertion method for Notion");
    await openAndCheckListboxName("Paste binding for Notion");
    await openAndCheckListboxName("Insertion method for Slack");

    const slider = dialog.querySelector<HTMLInputElement>(
      'input[type="range"]',
    )!;
    expect(slider.getAttribute("aria-label")).toBe(
      "Simulated typing speed for Slack",
    );
    // The thumb's open value label needs clearance from the switch above it.
    // Browser geometry checks cover the rendered bubble; jsdom checks the
    // spacing rule on the row that actually contains this slider.
    const speedRow =
      slider.closest(".MuiSlider-root")!.parentElement!.parentElement!;
    expect(speedRow.contains(slider)).toBe(true);
    expect(getComputedStyle(speedRow).paddingTop).toBe("32px");
    const toggle = dialog.querySelector<HTMLInputElement>(
      'input[role="switch"]',
    )!;
    expect(toggle.getAttribute("aria-label")).toBe(
      "Use default typing speed for Slack",
    );
    expect(toggle.checked).toBe(false);
    act(() =>
      setAppState({
        userPrefs: {
          insertionMethod: "type",
          typingSpeedMs: 5,
        } as NonNullable<typeof state.userPrefs>,
      }),
    );
    const defaultSlider = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Default simulated typing speed"]',
    )!;
    expect(defaultSlider).not.toBeNull();
    // Reserve room for the value bubble below the visible heading.
    expect(
      getComputedStyle(
        defaultSlider.closest(".MuiSlider-root")!.parentElement!.parentElement!,
      ).paddingTop,
    ).toBe("32px");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
