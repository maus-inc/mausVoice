// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { LOCAL_USER_ID } from "../../utils/user.utils";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  list: vi.fn(),
  replaceStyle: vi.fn(),
  replaceLanguage: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    listHotkeys: mocks.list,
    replaceStyleHotkeys: mocks.replaceStyle,
    replaceDictationLanguageHotkeys: mocks.replaceLanguage,
  }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../actions/tone.actions", () => ({ loadTones: vi.fn() }));
vi.mock("../../actions/user.actions", () => ({
  setPreferredLanguage: vi.fn(),
}));
vi.mock("react-intl", async (original) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(original);
});
vi.mock("../common/Keycap3d", () => ({ Keycap3d: () => <span /> }));

import { loadHotkeys } from "../../actions/hotkey.actions";
import { syncHotkeyCombosToNative } from "../../utils/keyboard.utils";
import { DictationLanguageDialog } from "./DictationLanguageDialog";
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

ensureUiHarness();

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Missing ${label}`);
  return found;
};
const sort = (rows: Hotkey[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.list.mockReset();
  mocks.replaceStyle.mockReset();
  mocks.replaceLanguage.mockReset();
  mocks.error.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it.each(["style", "language"] as const)(
  "keeps a committed %s draft retryable when a refresh skips real queued activation and then fails",
  async (kind) => {
    const original: Hotkey =
      kind === "style"
        ? { id: "old", actionName: "switch-to-style:test", keys: ["KeyA"] }
        : { id: "old", actionName: "dictate", keys: ["KeyA"] };
    let database: Hotkey[] = [original];
    const commit = deferred<void>();
    const read = deferred<Hotkey[]>();
    let firstCommit = true;
    const replace = async (next: Hotkey[], expected: Hotkey[]) => {
      if (firstCommit) {
        firstCommit = false;
        await commit.promise;
      }
      if (JSON.stringify(sort(database)) !== JSON.stringify(sort(expected))) {
        throw new Error(
          kind === "style"
            ? "STYLE_HOTKEYS_CHANGED"
            : "DICTATION_HOTKEYS_CHANGED",
        );
      }
      database = structuredClone(next);
      return structuredClone(database);
    };
    mocks.list.mockImplementation(async () => structuredClone(database));
    mocks.replaceStyle.mockImplementation(
      (_prefix: string, next: Hotkey[], _lease: unknown, expected: Hotkey[]) =>
        replace(next, expected),
    );
    mocks.replaceLanguage.mockImplementation(
      (primary: Hotkey, additional: Hotkey[], expected: Hotkey[]) =>
        replace([primary, ...additional], expected),
    );
    const state = structuredClone(INITIAL_APP_STATE);
    state.hotkeyStrategy = "listener";
    state.settings.hotkeysStatus = "success";
    state.settings.hotkeyIds = [original.id];
    state.hotkeyById[original.id] = original;
    state.tones.status = "success";
    state.userById[LOCAL_USER_ID] = {
      id: LOCAL_USER_ID,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      name: "Tester",
      onboarded: true,
      preferredLanguage: "en",
      playInteractionChime: false,
      hasFinishedTutorial: true,
      wordsThisMonth: 0,
      wordsTotal: 0,
    };
    if (kind === "style") {
      state.settings.styleHotkeysDialogOpen = true;
      state.toneById.test = {
        id: "test",
        name: "Concise",
        sortOrder: 1,
        isDeprecated: false,
      } as (typeof state.toneById)[string];
    } else state.settings.dictationLanguageDialogOpen = true;
    setAppState(state, true);
    // Start with an actual completed read, not a hand-marked success state.
    await act(async () => {
      await loadHotkeys();
      await syncHotkeyCombosToNative(() => false);
    });
    mocks.invoke.mockClear();
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          {kind === "style" ? (
            <StyleHotkeysDialog />
          ) : (
            <DictationLanguageDialog />
          )}
        </IntlProvider>,
      );
      await flush();
    });
    if (kind === "style") act(() => button("Clear style hotkey").click());
    else act(() => button("Add language").click());
    await act(async () => {
      button("Save").click();
      await flush();
    });
    expect(
      kind === "style" ? mocks.replaceStyle : mocks.replaceLanguage,
    ).toHaveBeenCalledOnce();
    mocks.list.mockReturnValueOnce(read.promise);
    let loading!: Promise<boolean>;
    act(() => {
      loading = loadHotkeys();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("loading");
    await act(async () => {
      commit.resolve();
      await flush();
    });
    expect(
      kind === "style"
        ? getAppState().settings.styleHotkeysDialogOpen
        : getAppState().settings.dictationLanguageDialogOpen,
    ).toBe(true);
    expect(button("Save").disabled).toBe(true);
    expect(
      mocks.invoke.mock.calls.filter(
        ([command]) => command === "sync_hotkey_combos",
      ),
    ).toHaveLength(0);
    if (kind === "style")
      expect(mocks.error).toHaveBeenCalledWith(
        "Could not activate the current hotkey. Please try again.",
      );
    else
      expect(document.body.textContent).toContain("Some changes may be saved");
    const committed = structuredClone(database);
    await act(async () => {
      read.reject(new Error("read failed"));
      await loading;
      await flush();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(button("Save").disabled).toBe(true);
    // The failed read stays visible, but the committed group can still restore
    // native grabs after the real write queue has settled.
    await vi.waitFor(() =>
      expect(
        mocks.invoke.mock.calls.filter(
          ([command]) => command === "sync_hotkey_combos",
        ),
      ).toHaveLength(1),
    );
    const applied = mocks.invoke.mock.calls.find(
      ([command]) => command === "sync_hotkey_combos",
    )?.[1] as { combos: string[][] };
    if (kind === "style") expect(applied.combos).not.toContainEqual(["KeyA"]);
    else expect(applied.combos).toContainEqual(["KeyA"]);
    await act(async () => {
      button("Try again").click();
      await flush();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(button("Save").disabled).toBe(false);
    await act(async () => {
      button("Save").click();
      await flush();
    });
    const calls =
      kind === "style"
        ? mocks.replaceStyle.mock.calls
        : mocks.replaceLanguage.mock.calls;
    const retryBaseline = kind === "style" ? calls[1][3] : calls[1][2];
    expect(sort(retryBaseline)).toEqual(sort(committed));
    expect(database).toEqual(committed);
    expect(
      kind === "style"
        ? getAppState().settings.styleHotkeysDialogOpen
        : getAppState().settings.dictationLanguageDialogOpen,
    ).toBe(false);
  },
);
