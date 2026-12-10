// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { theme } from "../../theme";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { AITranscriptionConfiguration } from "./AITranscriptionConfiguration";

vi.mock("../../actions/settings-local-transcription.actions", () => ({
  refreshLocalTranscriptionDevices: vi.fn(),
  refreshLocalTranscriptionModelStatuses: vi.fn(),
  selectValidLocalTranscriptionFallbackModel: vi.fn(),
  deleteLocalTranscriptionModel: vi.fn(),
  downloadLocalTranscriptionModel: vi.fn(),
  pauseLocalTranscriptionModelDownload: vi.fn(),
  resumeLocalTranscriptionModelDownload: vi.fn(),
  cancelLocalTranscriptionModelDownload: vi.fn(),
}));
vi.mock("../../hooks/system-capabilities.hooks", () => ({
  useSystemCapabilities: () => ({ capabilities: null }),
}));
vi.mock("./ApiKeyList", () => ({ ApiKeyList: () => null }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
ensureUiHarness();

it("does not expose model group headings as selectable options", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.aiTranscription.mode = "local";
    draft.settings.aiTranscription.availableDevices = [
      { id: "cpu", name: `Processor ${"W".repeat(90)}`, mode: "cpu" },
    ];
    draft.settings.aiTranscription.device = "cpu";
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={{}} onError={() => undefined}>
          <ThemeProvider theme={theme}>
            <AITranscriptionConfiguration />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const deviceSelect = container.querySelector<HTMLElement>(
      '[aria-labelledby="processing-device-label"]',
    )!;
    expect(deviceSelect.textContent).toContain(`Processor ${"W".repeat(90)}`);
    expect(deviceSelect.textContent).toContain("(CPU)");
    const select = container.querySelector<HTMLElement>(
      '[aria-labelledby="transcription-model-label"]',
    )!;
    expect(select).not.toBeNull();
    act(() =>
      select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    const choices = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="option"]:not([aria-hidden="true"])',
      ),
    ];
    expect(
      choices.some((choice) => choice.textContent?.includes("Whisper Small")),
    ).toBe(true);
    expect(
      choices.some((choice) =>
        choice.classList.contains("MuiListSubheader-root"),
      ),
    ).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
