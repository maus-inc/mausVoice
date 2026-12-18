// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const actions = vi.hoisted(() => ({ launch: vi.fn(), quit: vi.fn() }));
vi.mock("../../store", () => ({ useAppStore: () => true }));
vi.mock("../../actions/elevation.actions", () => ({
  launchNormallyAfterElevationDecline: actions.launch,
  quitAfterElevationDecline: actions.quit,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
import { ElevationDeclinedDialog } from "./ElevationDeclinedDialog";
ensureUiHarness();

it("makes the potentially scrolling explanation keyboard reachable and identifies it", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ElevationDeclinedDialog />));
    const dialog = document.querySelector('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]');
    expect(region).not.toBeNull();
    expect(region?.tabIndex).toBe(0);
    const title = document.getElementById(
      region!.getAttribute("aria-labelledby")!,
    );
    expect(title?.textContent).toBe("Administrator permission declined");
    const description = document.getElementById(
      dialog.getAttribute("aria-describedby")!,
    );
    expect(description?.textContent).toContain("input capture may not work");
    expect(region?.contains(description)).toBe(true);
    expect(document.activeElement?.textContent).toBe("Launch normally");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps launch, escape, and close-app actions distinct", async () => {
  actions.launch.mockReset();
  actions.quit.mockReset();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ElevationDeclinedDialog />));
    const dialog = document.querySelector('[role="dialog"]')!;
    const buttons = Array.from(dialog.querySelectorAll("button"));
    const close = buttons.find(
      (button) => button.textContent === "Close mausVoice",
    )!;
    const launch = buttons.find(
      (button) => button.textContent === "Launch normally",
    )!;
    await act(async () => launch.click());
    expect(actions.launch).toHaveBeenCalledTimes(1);
    expect(actions.quit).not.toHaveBeenCalled();
    await act(async () => close.click());
    expect(actions.quit).toHaveBeenCalledTimes(1);
    expect(actions.launch).toHaveBeenCalledTimes(1);
    await act(async () =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(actions.launch).toHaveBeenCalledTimes(2);
    expect(actions.quit).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
