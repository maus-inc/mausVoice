// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { ConfirmDialog } from "../common/ConfirmDialog";
import { KeytermsConsentExplanation } from "./KeytermsConsentExplanation";

ensureUiHarness();

it("provides a named focus target for the surcharge explanation", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(ConfirmDialog, {
          isOpen: true,
          title: "Enable ElevenLabs keyterms?",
          content: createElement(KeytermsConsentExplanation),
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
        }),
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]')!;
    expect(region.getAttribute("aria-label")).toBe(
      "Enable ElevenLabs keyterms?",
    );
    expect(region.tabIndex).toBe(0);
    expect(region.textContent).toContain("20% surcharge");
    act(() => region.focus());
    expect(document.activeElement).toBe(region);
    expect(dialog.getAttribute("aria-describedby")).toBe(
      region.closest(".MuiDialogContentText-root")?.id,
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
