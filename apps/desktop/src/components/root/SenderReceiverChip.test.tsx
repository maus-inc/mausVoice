// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { SenderReceiverChip } from "./SenderReceiverChip";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => {
  vi.useRealTimers();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("exposes both remote status explanations on keyboard focus", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.userPrefs = {
    remoteOutputEnabled: true,
    remoteTargetDeviceId: "fixture",
  } as NonNullable<typeof state.userPrefs>;
  state.pairedRemoteDeviceById.fixture = {
    id: "fixture",
    name: "Sample device",
  } as (typeof state.pairedRemoteDeviceById)[string];
  state.remoteReceiverStatus = { enabled: true } as NonNullable<
    typeof state.remoteReceiverStatus
  >;
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme}>
          <IntlProvider locale="en" messages={en}>
            <SenderReceiverChip />
          </IntlProvider>
        </ThemeProvider>,
      );
    });
    const chips = [...host.querySelectorAll<HTMLElement>('[tabindex="0"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Sender",
      "Receiver",
    ]);
    vi.useFakeTimers();
    for (const [chip, text] of [
      [chips[0], "Sending to Sample device"],
      [chips[1], "Receiver is listening for remote transcripts"],
    ] as const) {
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        chip!.focus();
        vi.advanceTimersByTime(1000);
      });
      const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(tip.textContent).toBe(text);
      expect(chip!.getAttribute("aria-describedby")).toBe(tip.id);
      act(() => {
        chip!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        chip!.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        );
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect((tip.firstElementChild as HTMLElement).style.opacity).toBe("1");
      expect(chip!.getAttribute("aria-describedby")).toBe(tip.id);
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      act(() => chip!.blur());
      act(() =>
        chip!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const hovered = document.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(hovered.textContent).toBe(text);
      act(() =>
        chip!.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect((hovered.firstElementChild as HTMLElement).style.opacity).toBe(
        "0",
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        chip!.focus();
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const focusedAgain =
        document.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(focusedAgain.textContent).toBe(text);
      act(() => chip!.blur());
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(
        (focusedAgain.firstElementChild as HTMLElement).style.opacity,
      ).toBe("0");
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
