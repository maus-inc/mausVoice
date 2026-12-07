// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<Hotkey[]>>(),
  replace: vi.fn(),
  sync: vi.fn<() => Promise<boolean>>(),
  error: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    listHotkeys: mocks.list,
    replaceStyleHotkeys: mocks.replace,
  }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../common/Keycap3d", () => ({ Keycap3d: () => <span /> }));

import { loadHotkeys } from "../../actions/hotkey.actions";
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";
import { enqueueHotkeyWrite } from "../../utils/hotkey-write-queue";
import { applyReplacedStyleHotkeys } from "../../utils/style-hotkey";

ensureUiHarness();

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise was not initialized");
  };
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
};

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

it("waits for an in-flight style-group replacement before loading shortcuts", async () => {
  const old: Hotkey = {
    id: "style",
    actionName: "switch-to-style:test",
    keys: ["KeyA"],
  };
  const replacement = deferred<Hotkey[]>();
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.replace.mockReset().mockReturnValue(replacement.promise);
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.hotkeyStrategy = "listener";
    draft.settings.hotkeysStatus = "success";
    draft.settings.hotkeyIds = [old.id];
    draft.hotkeyById[old.id] = old;
    draft.settings.styleHotkeysDialogOpen = true;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => {
    const element = [...document.querySelectorAll("button")].find(
      (candidate) =>
        candidate.textContent?.trim() === label ||
        candidate.getAttribute("aria-label") === label,
    );
    if (!element) throw new Error(`Missing button: ${label}`);
    return element;
  };

  try {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <StyleHotkeysDialog />
        </IntlProvider>,
      );
      await flush();
    });
    act(() => button("Clear style hotkey").click());

    await act(async () => {
      button("Save").click();
      await flush();
    });
    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(mocks.replace.mock.calls[0][1]).toEqual([]);
    let loading: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      loading = loadHotkeys();
      await flush();
    });
    expect(mocks.list).not.toHaveBeenCalled();
    expect(getAppState().settings.hotkeysStatus).toBe("loading");
    await act(async () => {
      replacement.resolve([]);
      await loading;
      await flush();
    });

    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(getAppState().hotkeyById.style).toBeUndefined();
    expect(getAppState().settings.hotkeyIds).not.toContain("style");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("retries a read that started before another editor committed a style-group replacement", async () => {
  const old: Hotkey = {
    id: "style",
    actionName: "switch-to-style:test",
    keys: ["KeyA"],
  };
  const oldRead = deferred<Hotkey[]>();
  mocks.list
    .mockReset()
    .mockReturnValueOnce(oldRead.promise)
    .mockResolvedValue([]);
  mocks.sync.mockReset().mockResolvedValue(true);
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.hotkeyStrategy = "listener";
    draft.settings.hotkeysStatus = "success";
    draft.settings.hotkeyIds = [old.id];
    draft.hotkeyById[old.id] = old;
  });
  const loading = loadHotkeys();
  await flush();
  expect(mocks.list).toHaveBeenCalledOnce();
  // A different editor can commit while the read is in flight. This is the
  // same queue and publication used by the dialog, without bypassing its UI
  // rule that prevents starting a new Save during a refresh.
  await enqueueHotkeyWrite(async () => {
    produceAppState((draft) =>
      applyReplacedStyleHotkeys(draft, "switch-to-style:", []),
    );
  });
  oldRead.resolve([old]);
  expect(await loading).toBe(true);
  expect(mocks.list).toHaveBeenCalledTimes(2);
  expect(getAppState().hotkeyById.style).toBeUndefined();
  expect(getAppState().settings.hotkeyIds).not.toContain("style");
});
