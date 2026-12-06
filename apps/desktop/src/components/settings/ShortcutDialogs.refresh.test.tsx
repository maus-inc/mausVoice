// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { expectShortcutRetryTouchTarget } from "../../../test/helpers/shortcut-retry";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  replace: vi.fn(),
  saveLanguages: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("../../actions/hotkey.actions", () => ({ loadHotkeys: mocks.load }));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ replaceStyleHotkeys: mocks.replace }),
}));
vi.mock("./save-dictation-language-settings", () => ({
  saveDictationLanguageSettings: mocks.saveLanguages,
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
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

ensureUiHarness();

const hotkey = (actionName: string, keys: string[]): Hotkey => ({
  id: "stored",
  actionName,
  keys,
});
const button = (name: string): HTMLButtonElement => {
  const match = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!match) throw new Error(`Button not found: ${name}`);
  return match;
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.load.mockReset().mockResolvedValue(undefined);
  mocks.replace.mockReset().mockResolvedValue([]);
  mocks.saveLanguages.mockReset().mockResolvedValue(undefined);
  mocks.sync.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

const render = (child: React.ReactNode) => {
  act(() => {
    root.render(
      <IntlProvider locale="en" messages={en}>
        {child}
      </IntlProvider>,
    );
  });
};

it("does not draft cached style shortcuts when opened during a refresh", async () => {
  const stale = hotkey("switch-to-style:test", ["KeyA"]);
  const fresh = hotkey("switch-to-style:test", ["KeyB"]);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "loading";
    draft.hotkeyById.stored = stale;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  expect(
    document.querySelector('[data-testid="style-hotkeys-dialog-skeleton"]'),
  ).not.toBeNull();
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]'),
  ).toBeNull();
  expect(button("Save").disabled).toBe(true);

  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = fresh;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("B");
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [fresh],
    expect.any(Object),
    [fresh],
  );
});

it("keeps an edited style draft when reloading after a conflict fails", async () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const newer = hotkey("switch-to-style:test", ["KeyB"]);
  mocks.replace.mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"));
  mocks.load
    .mockImplementationOnce(async () => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      });
    })
    .mockImplementationOnce(async () => {
      produceAppState((draft) => {
        draft.hotkeyById.stored = newer;
        draft.settings.hotkeysStatus = "success";
      });
    });
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  const clear = document.querySelector<HTMLButtonElement>(
    '[aria-label="Clear style hotkey"]',
  );
  if (!clear) throw new Error("Clear style hotkey button not found");
  act(() => clear.click());
  await act(async () => button("Save").click());
  expect(document.body.textContent).toContain("Failed to load style hotkeys.");
  const alert = document.querySelector<HTMLElement>(
    '[data-testid="style-hotkeys-dialog-error"]',
  );
  const message = alert?.querySelector<HTMLElement>(".MuiAlert-message");
  if (!alert || !message) throw new Error("Style hotkey error not found");
  expect(getComputedStyle(alert).flexWrap).toBe("wrap");
  expect(getComputedStyle(message).flex).toBe("1 1 120px");
  expectShortcutRetryTouchTarget(button("Try again"));

  await act(async () => button("Try again").click());
  expect(
    document.querySelector('[aria-label="Clear style hotkey"]'),
  ).toBeNull();
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenLastCalledWith(
    "switch-to-style:",
    [],
    expect.any(Object),
    [original],
  );
});

it("waits for a successful shortcut retry before drafting languages", async () => {
  const stale = hotkey("dictate", ["KeyA"]);
  const fresh = hotkey("dictate", ["KeyB"]);
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "loading";
    draft.hotkeyById.stored = stale;
  });
  render(<DictationLanguageDialog />);
  expect(document.body.textContent).toContain("Loading shortcuts");
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]'),
  ).toBeNull();
  expect(button("Save").disabled).toBe(true);

  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
    });
  });
  expect(document.body.textContent).toContain("Could not load shortcuts");
  expectShortcutRetryTouchTarget(button("Try again"));
  act(() => button("Try again").click());
  expect(mocks.load).toHaveBeenCalledOnce();
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = fresh;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("B");
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    [expect.objectContaining({ hotkeyKeys: ["KeyB"] })],
    expect.any(String),
    expect.any(String),
    [fresh],
  );
});

it("retains an edited language draft and its conflict snapshot across a refresh", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const newer = hotkey("dictate", ["KeyB"]);
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  // An already-open draft remains editable during a subsequent refresh.
  act(() => button("Add language").click());
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = newer;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("A");
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).not.toBeNull();
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    [expect.objectContaining({ hotkeyKeys: ["KeyA"] }), expect.any(Object)],
    expect.any(String),
    expect.any(String),
    [original],
  );
});

it("refreshes an untouched language draft after the new snapshot arrives", () => {
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = hotkey("dictate", ["KeyA"]);
  });
  render(<DictationLanguageDialog />);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = hotkey("dictate", ["KeyB"]);
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("B");
});
