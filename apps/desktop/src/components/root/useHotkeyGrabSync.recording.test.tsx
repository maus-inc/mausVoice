// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));
vi.mock("../../actions/app.actions", () => ({ showErrorSnackbar: vi.fn() }));
vi.mock("../../i18n/intl", () => ({
  getIntl: () => ({ formatMessage: () => "activation failed" }),
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  isMainLocalDataWindow: () => true,
}));

import { useHotkeyGrabSync } from "./useHotkeyGrabSync";

ensureUiHarness();

const Harness = () => {
  useHotkeyGrabSync(true);
  return null;
};

type ListenerPayload = { combos: string[][]; generation: number };
type CompositorPayload = {
  bindings: { actionName: string; keys: string[] }[];
  generation: number;
};

const payloads = <T,>(command: string): T[] =>
  mocks.invoke.mock.calls
    .filter(([name]) => name === command)
    .map(([, payload]) => payload as T);

describe("recording-only hotkey cleanup during a refresh", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    mocks.invoke
      .mockReset()
      .mockImplementation((command) =>
        Promise.resolve(
          command === "get_hotkey_sync_generation" ? 0 : undefined,
        ),
      );
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it.each(["loading", "error"] as const)(
    "removes Escape from both native payloads when recording stops during %s",
    async (status) => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
        draft.activeRecordingMode = "dictate";
        draft.settings.hotkeysHaveLoaded = true;
        draft.settings.hotkeysStatus = status;
        draft.hotkeyById.cancel = {
          id: "cancel",
          actionName: "cancel-transcription",
          keys: ["Escape"],
        };
      });
      await act(async () => root.render(<Harness />));
      await vi.waitFor(() => {
        expect(
          payloads<CompositorPayload>("sync_compositor_hotkeys"),
        ).toHaveLength(1);
      });
      expect(
        payloads<ListenerPayload>("sync_hotkey_combos")[0].combos,
      ).toContainEqual(["Escape"]);
      expect(
        payloads<ListenerPayload>("sync_hotkey_combos")[0].generation,
      ).toBe(0);
      expect(
        payloads<CompositorPayload>("sync_compositor_hotkeys")[0].bindings,
      ).toContainEqual({
        actionName: "cancel-transcription",
        keys: ["Escape"],
      });
      expect(
        payloads<CompositorPayload>("sync_compositor_hotkeys")[0].generation,
      ).toBe(0);

      await act(async () => {
        produceAppState((draft) => {
          draft.activeRecordingMode = null;
        });
      });
      await vi.waitFor(() => {
        expect(
          payloads<CompositorPayload>("sync_compositor_hotkeys"),
        ).toHaveLength(2);
      });
      expect(
        payloads<ListenerPayload>("sync_hotkey_combos")[1].combos,
      ).not.toContainEqual(["Escape"]);
      expect(
        payloads<ListenerPayload>("sync_hotkey_combos")[1].generation,
      ).toBe(0);
      expect(
        payloads<CompositorPayload>("sync_compositor_hotkeys")[1].bindings,
      ).not.toContainEqual({
        actionName: "cancel-transcription",
        keys: ["Escape"],
      });
      expect(
        payloads<CompositorPayload>("sync_compositor_hotkeys")[1].generation,
      ).toBe(0);
    },
  );
});
