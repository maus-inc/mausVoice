// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
const mocks = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));
vi.mock("../../utils/open-url.utils", () => ({
  openExternalUrl: mocks.openExternalUrl,
}));
import { GpuMigrationDialog } from "./GpuMigrationDialog";
ensureUiHarness();

it("exposes the potentially scrolling migration guidance and keeps its actions distinct", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  mocks.openExternalUrl.mockReset();
  try {
    await act(async () =>
      root.render(<GpuMigrationDialog open onClose={close} />),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]');
    expect(region).not.toBeNull();
    expect(region?.tabIndex).toBe(0);
    const title = document.getElementById(
      region!.getAttribute("aria-labelledby")!,
    );
    expect(title?.textContent).toBe("The GPU app is being deprecated");
    expect(region?.textContent).toContain(
      "Install and sign in with the same account",
    );
    const buttons = Array.from(dialog.querySelectorAll("button"));
    await act(async () =>
      buttons
        .find((button) => button.textContent === "Open download page")!
        .click(),
    );
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://maus-inc.github.io/mausVoice/",
      "the migration guide",
    );
    expect(close).not.toHaveBeenCalled();
    await act(async () =>
      buttons.find((button) => button.textContent === "Later")!.click(),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
