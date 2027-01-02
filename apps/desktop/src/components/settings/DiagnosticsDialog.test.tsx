// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { DiagnosticsDialog } from "./DiagnosticsDialog";

const mocks = vi.hoisted(() => ({
  readiness: vi.fn(),
  invoke: vi.fn(),
  error: vi.fn(),
  logDir: vi.fn(),
  reveal: vi.fn(),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../actions/app.actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../actions/app.actions")>()),
  showErrorSnackbar: (...args: unknown[]) => mocks.error(...args),
}));
vi.mock("../../actions/native.actions", () => ({
  logMicrophoneReadiness: (...args: unknown[]) => mocks.readiness(...args),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));
vi.mock("@tauri-apps/api/path", () => ({
  appLogDir: (...args: unknown[]) => mocks.logDir(...args),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  revealItemInDir: (...args: unknown[]) => mocks.reveal(...args),
}));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("test"),
}));
ensureUiHarness();

describe("DiagnosticsDialog", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(async () => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.diagnosticsDialogOpen = true;
    });
    mocks.readiness.mockReset();
    mocks.invoke.mockReset();
    mocks.error.mockReset();
    mocks.logDir.mockReset().mockResolvedValue("/synthetic/logs");
    mocks.reveal.mockReset().mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <DiagnosticsDialog />
        </IntlProvider>,
      ),
    );
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("names the logs-folder action and opens the returned path", async () => {
    const action = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Open logs folder",
    )!;
    expect(action).toBeTruthy();
    await act(async () => {
      action.click();
    });
    expect(mocks.logDir).toHaveBeenCalledTimes(1);
    expect(mocks.reveal).toHaveBeenCalledWith("/synthetic/logs");
  });

  it("reports a failure to open the logs folder", async () => {
    mocks.logDir.mockRejectedValueOnce(new Error("synthetic path failure"));
    const action = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Open logs folder",
    )!;
    await act(async () => {
      action.click();
    });
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it("makes the diagnostic details a named keyboard scroll region", () => {
    const dialog = document.querySelector('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]')!;
    expect(region.textContent).toContain(
      "The support bundle includes account details and logs. Review it before sharing.",
    );
    expect(region.textContent).toContain(
      "Logs that are not valid UTF-8 are omitted from the bundle.",
    );
    expect(region.tabIndex).toBe(0);
    expect(
      [...region.querySelectorAll("h3")].map((heading) => heading.textContent),
    ).toEqual(["Version", "User", "Processing"]);
    expect(region.getAttribute("aria-labelledby")).toBe(
      dialog.getAttribute("aria-labelledby"),
    );
    act(() => region.focus());
    expect(document.activeElement).toBe(region);
  });

  it("allows dismissal without duplicating an export that is still pending", async () => {
    let resolve!: () => void;
    mocks.readiness.mockReturnValue(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    mocks.invoke.mockResolvedValue(true);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const button = [...dialog.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Download",
    )!;
    act(() => {
      button.click();
      button.click();
    });
    expect(mocks.readiness).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(document.activeElement).toBe(
      dialog.querySelector('[role="region"]'),
    );
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(getAppState().settings.diagnosticsDialogOpen).toBe(false);
    act(() =>
      produceAppState((draft) => {
        draft.settings.diagnosticsDialogOpen = true;
      }),
    );
    expect(button.disabled).toBe(true);
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });
  it("re-enables export after failure so it can be retried", async () => {
    mocks.readiness.mockResolvedValue(undefined);
    mocks.invoke.mockRejectedValueOnce(new Error("synthetic export failure"));
    mocks.invoke.mockResolvedValueOnce(false);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const button = [...dialog.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Download",
    )!;
    await act(async () => {
      button.click();
    });
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(button.disabled).toBe(false);
    await act(async () => {
      button.click();
    });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    expect(button.disabled).toBe(false);
  });
});
