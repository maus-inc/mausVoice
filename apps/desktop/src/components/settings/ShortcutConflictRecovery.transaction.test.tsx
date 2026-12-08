// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { LOCAL_USER_ID } from "../../utils/user.utils";
import { enqueueHotkeyWrite } from "../../utils/hotkey-write-queue";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  replace: vi.fn(),
  sync: vi.fn(),
  language: vi.fn(),
  tones: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    listHotkeys: mocks.list,
    replaceDictationLanguageHotkeys: mocks.replace,
  }),
}));
vi.mock("../../actions/user.actions", () => ({
  setPreferredLanguage: mocks.language,
}));
vi.mock("../../actions/tone.actions", () => ({ loadTones: mocks.tones }));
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

import { DictationLanguageDialog } from "./DictationLanguageDialog";

ensureUiHarness();

const primary = (key: string): Hotkey => ({
  id: "primary",
  actionName: "dictate",
  keys: [key],
});
const orderById = (rows: Hotkey[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));
const button = (label: string) => {
  const result = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
};

let database: Hotkey[];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  database = [primary("KeyA")];
  mocks.list
    .mockReset()
    .mockImplementation(async () => structuredClone(database));
  mocks.replace
    .mockReset()
    .mockImplementation(
      async (nextPrimary: Hotkey, additional: Hotkey[], expected: Hotkey[]) => {
        const current = database.filter(
          (item) =>
            item.actionName === "dictate" ||
            item.actionName.startsWith("additional-language:"),
        );
        if (
          JSON.stringify(orderById(current)) !==
          JSON.stringify(orderById(expected))
        ) {
          throw new Error("DICTATION_HOTKEYS_CHANGED");
        }
        database = structuredClone([nextPrimary, ...additional]);
      },
    );
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.tones.mockReset().mockResolvedValue(undefined);
  mocks.error.mockReset();
  mocks.language.mockReset().mockImplementation(async (language: string) => {
    produceAppState((draft) => {
      draft.userById[LOCAL_USER_ID]!.preferredLanguage = language;
    });
  });

  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.dictationLanguageDialogOpen = true;
  state.settings.hotkeysStatus = "success";
  state.hotkeyById.primary = primary("KeyA");
  state.settings.hotkeyIds = ["primary"];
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
  setAppState(state, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <IntlProvider locale="en" messages={en}>
        <DictationLanguageDialog />
      </IntlProvider>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("keeps a cleared primary row cleared when another dictate binding is saved", async () => {
  const cleared: Hotkey = { id: "a-cleared", actionName: "dictate", keys: [] };
  const bound: Hotkey = {
    id: "b-bound",
    actionName: "dictate",
    keys: ["KeyB"],
  };
  act(() => {
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = false;
    });
  });
  database = [bound, cleared];
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById = { "b-bound": bound, "a-cleared": cleared };
      draft.settings.hotkeyIds = ["b-bound", "a-cleared"];
      draft.settings.dictationLanguageDialogOpen = true;
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("Set hotkey");

  await act(async () => button("Save").click());
  expect(orderById(database)).toEqual(orderById([cleared, bound]));
  expect(mocks.replace).toHaveBeenCalledWith(
    cleared,
    [bound],
    orderById([cleared, bound]),
    expect.any(Object),
  );
});

it("does not write an untouched language when the preference changes after Save is queued", async () => {
  let release!: () => void;
  const blocked = enqueueHotkeyWrite(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await vi.waitFor(() => expect(release).toBeDefined());
  try {
    await act(async () => button("Save").click());
    expect(mocks.replace).not.toHaveBeenCalled();
    act(() => {
      produceAppState((draft) => {
        draft.userById[LOCAL_USER_ID]!.preferredLanguage = "fr";
      });
    });
    await act(async () => {
      release();
      await blocked;
      await vi.waitFor(() => expect(mocks.replace).toHaveBeenCalledOnce());
    });
    await vi.waitFor(() =>
      expect(getAppState().settings.dictationLanguageDialogOpen).toBe(false),
    );
    expect(mocks.language).not.toHaveBeenCalled();
    expect(getAppState().userById[LOCAL_USER_ID]?.preferredLanguage).toBe("fr");
  } finally {
    release();
    await blocked;
  }
});

it("preserves an explicit language edit when the same preference is still being saved elsewhere", async () => {
  const selector = document.querySelector<HTMLElement>(
    '[role="combobox"][aria-label="Language 1"]',
  );
  if (!selector) throw new Error("Language selector not found");
  act(() =>
    selector.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  const french = document.querySelector<HTMLElement>(
    '[role="option"][data-value="fr"]',
  );
  if (!french) throw new Error("French option not found");
  act(() => french.click());
  // A separate user-mutation queue can publish this value optimistically and
  // still roll it back. The dialog's explicit edit must enqueue its own write.
  act(() => {
    produceAppState((draft) => {
      draft.userById[LOCAL_USER_ID]!.preferredLanguage = "fr";
    });
  });
  await act(async () => button("Save").click());
  expect(mocks.language).toHaveBeenCalledWith("fr", expect.any(Object), {
    showErrorToast: false,
  });
  expect(getAppState().settings.dictationLanguageDialogOpen).toBe(false);
});

it("keeps a saved language, reloads concurrent shortcuts, and refuses a second conflict", async () => {
  const selector = document.querySelector<HTMLElement>(
    '[role="combobox"][aria-label="Language 1"]',
  );
  if (!selector) throw new Error("Language selector not found");
  act(() =>
    selector.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  const french = document.querySelector<HTMLElement>(
    '[role="option"][data-value="fr"]',
  );
  if (!french) throw new Error("French option not found");
  act(() => french.click());
  database = [primary("KeyB")];

  await act(async () => button("Save").click());
  expect(mocks.language).toHaveBeenCalledWith("fr", expect.any(Object), {
    showErrorToast: false,
  });
  expect(getAppState().userById[LOCAL_USER_ID]?.preferredLanguage).toBe("fr");
  expect(database).toEqual([primary("KeyB")]);
  expect(document.body.textContent).toContain(
    "Some language changes may already be saved.",
  );
  expect(button("Save").disabled).toBe(true);

  await act(async () => button("Reload shortcuts").click());
  expect(
    document.querySelector('[aria-label="Language 1"]')?.textContent,
  ).toContain("Français");
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("B");
  database = [primary("KeyC")];
  await act(async () => button("Save").click());
  expect(database).toEqual([primary("KeyC")]);
  expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
  expect(button("Save").disabled).toBe(true);
  await act(async () => button("Reload shortcuts").click());
  await act(async () => button("Save").click());
  expect(database).toEqual([primary("KeyC")]);
  expect(mocks.language).toHaveBeenCalledOnce();
  expect(getAppState().settings.dictationLanguageDialogOpen).toBe(false);
});

it("keeps the committed language draft visible if a reload is superseded", async () => {
  const selector = document.querySelector<HTMLElement>(
    '[role="combobox"][aria-label="Language 1"]',
  );
  if (!selector) throw new Error("Language selector not found");
  act(() =>
    selector.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  const french = document.querySelector<HTMLElement>(
    '[role="option"][data-value="fr"]',
  );
  if (!french) throw new Error("French option not found");
  act(() => french.click());
  database = [primary("KeyB")];
  await act(async () => button("Save").click());
  expect(
    document.querySelector('[aria-label="Language 1"]')?.textContent,
  ).toContain("Français");
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("A");

  let resolveFirst!: (rows: Hotkey[]) => void;
  let resolveSecond!: (rows: Hotkey[]) => void;
  const first = new Promise<Hotkey[]>((resolve) => {
    resolveFirst = resolve;
  });
  const second = new Promise<Hotkey[]>((resolve) => {
    resolveSecond = resolve;
  });
  mocks.list.mockReturnValueOnce(first).mockReturnValueOnce(second);
  act(() => button("Reload shortcuts").click());
  // Allow the first request to pass the write-queue barrier and reach its
  // repository read before starting the superseding request.
  await act(async () => {
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  });
  const { loadHotkeys } = await import("../../actions/hotkey.actions");
  let other!: Promise<boolean>;
  act(() => {
    other = loadHotkeys();
  });
  await act(async () => {
    resolveSecond([primary("KeyB")]);
    await other;
  });
  await act(async () => {
    resolveFirst([primary("KeyC")]);
    await first;
  });
  expect(button("Save").disabled).toBe(true);
  expect(
    document.querySelector('[aria-label="Language 1"]')?.textContent,
  ).toContain("Français");
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("A");
});

it.each(["rejected", "skipped"])(
  "retries a committed language group when native activation is %s and no one else changed it",
  async (failure) => {
    if (failure === "rejected") {
      mocks.sync.mockRejectedValueOnce(new Error("native activation failed"));
    } else {
      mocks.sync.mockResolvedValueOnce(false);
    }
    act(() => button("Add language").click());
    await act(async () => button("Save").click());
    const committed = structuredClone(database);
    expect(committed).toHaveLength(2);
    expect(document.body.textContent).toContain("Some changes may be saved");

    await act(async () => button("Save").click());
    expect(mocks.replace.mock.calls[1][2]).toEqual(orderById(committed));
    expect(database).toEqual(committed);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.dictationLanguageDialogOpen).toBe(false);
  },
);

it("retries a committed language group after activation fails without overwriting a later edit", async () => {
  mocks.sync.mockRejectedValueOnce(new Error("native activation failed"));
  act(() => button("Add language").click());
  await act(async () => button("Save").click());
  expect(database).toHaveLength(2);
  expect(document.body.textContent).toContain("Some changes may be saved");
  expect(getAppState().settings.dictationLanguageDialogOpen).toBe(true);
  const committed = structuredClone(database);

  // Another window changes the committed group before the user retries.
  database = [primary("KeyC")];
  await act(async () => button("Save").click());
  expect(mocks.replace.mock.calls[1][2]).toEqual(orderById(committed));
  expect(database).toEqual([primary("KeyC")]);
  expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
  expect(button("Save").disabled).toBe(true);
});
