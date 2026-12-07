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
import { getAppState, produceAppState, setAppState } from "../../store";
import { LOCAL_USER_ID } from "../../utils/user.utils";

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
vi.mock("./save-dictation-language-settings", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("./save-dictation-language-settings")
  >()),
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
import { DictationHotkeyActivationError } from "./save-dictation-language-settings";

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
  mocks.load.mockReset().mockResolvedValue(true);
  mocks.replace.mockReset().mockResolvedValue([]);
  mocks.saveLanguages.mockReset().mockResolvedValue(undefined);
  mocks.sync.mockReset().mockResolvedValue(true);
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

const seedLanguageDialog = () => {
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = hotkey("dictate", ["KeyA"]);
    draft.userById[LOCAL_USER_ID] = {
      id: LOCAL_USER_ID,
      name: "Tester",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      onboarded: true,
      preferredLanguage: "en",
      playInteractionChime: false,
      hasFinishedTutorial: true,
      wordsThisMonth: 0,
      wordsTotal: 0,
    };
  });
};

it("follows an external primary-language change without discarding an edited shortcut", async () => {
  seedLanguageDialog();
  render(<DictationLanguageDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Hotkey for language 1"]',
  );
  if (!recorder) throw new Error("Missing dictation recorder");
  act(() => recorder.focus());
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = ["KeyC"];
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = [];
      draft.userById[LOCAL_USER_ID]!.preferredLanguage = "fr";
    });
  });
  expect(
    document.querySelector('[aria-label="Language 1"]')?.textContent,
  ).toContain("Français");
  expect(recorder.textContent).toContain("C");
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    [expect.objectContaining({ language: "fr", hotkeyKeys: ["KeyC"] })],
    "fr",
    "fr",
    [hotkey("dictate", ["KeyA"])],
    false,
  );
});

it("uses the current untouched language even if Save precedes a React rerender", async () => {
  seedLanguageDialog();
  render(<DictationLanguageDialog />);
  await act(async () => {
    produceAppState((draft) => {
      draft.userById[LOCAL_USER_ID]!.preferredLanguage = "fr";
    });
    button("Save").click();
  });
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    [expect.objectContaining({ language: "fr", hotkeyKeys: ["KeyA"] })],
    "fr",
    "fr",
    [hotkey("dictate", ["KeyA"])],
    false,
  );
});

it("preserves an explicitly edited primary language when the preference changes", async () => {
  seedLanguageDialog();
  render(<DictationLanguageDialog />);
  const selector = document.querySelector<HTMLElement>(
    '[role="combobox"][aria-label="Language 1"]',
  );
  if (!selector) throw new Error("Language selector not found");
  act(() =>
    selector.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  const french = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((option) => option.textContent?.includes("Français"));
  if (!french) throw new Error("French option not found");
  act(() => french.click());
  act(() => {
    produceAppState((draft) => {
      draft.userById[LOCAL_USER_ID]!.preferredLanguage = "de";
    });
  });
  expect(selector.textContent).toContain("Français");
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    [expect.objectContaining({ language: "fr" })],
    "de",
    "en",
    [hotkey("dictate", ["KeyA"])],
    true,
  );
});

it("keeps an active dictation recorder and its baseline when a refresh succeeds", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const refreshed = hotkey("dictate", ["KeyB"]);
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Hotkey for language 1"]',
  );
  if (!recorder) throw new Error("Missing dictation recorder");
  act(() => recorder.focus());
  expect(getAppState().isRecordingHotkey).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = refreshed;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(document.activeElement).toBe(recorder);
  expect(getAppState().isRecordingHotkey).toBe(true);
  expect(recorder.textContent).toContain("Recording");
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = ["KeyC"];
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = [];
    });
  });
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenCalledWith(
    expect.arrayContaining([expect.objectContaining({ hotkeyKeys: ["KeyC"] })]),
    expect.any(String),
    expect.any(String),
    [original],
    false,
  );
});

it("keeps the active style recorder's baseline when a refresh succeeds", async () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const refreshed = hotkey("switch-to-style:test", ["KeyB"]);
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
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Shortcut for Concise"]',
  );
  if (!recorder) throw new Error("Missing style recorder");
  act(() => recorder.focus());
  expect(getAppState().isRecordingHotkey).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = refreshed;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(document.activeElement).toBe(recorder);
  expect(getAppState().isRecordingHotkey).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = ["KeyC"];
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = [];
    });
  });
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [expect.objectContaining({ keys: ["KeyC"] })],
    expect.any(Object),
    [original],
  );
});

it("applies deferred style changes after recording without losing the captured shortcut", async () => {
  const first = hotkey("switch-to-style:test", ["KeyA"]);
  const second = {
    id: "second",
    actionName: "switch-to-style:new",
    keys: ["KeyB"],
  };
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
    draft.hotkeyById.stored = first;
    draft.hotkeyById.second = second;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Shortcut for Concise"]',
  );
  if (!recorder) throw new Error("Missing style recorder");
  act(() => recorder.focus());
  act(() => {
    produceAppState((draft) => {
      draft.toneById.new = {
        id: "new",
        name: "Detailed",
        sortOrder: 2,
        isDeprecated: false,
      } as (typeof draft.toneById)[string];
    });
  });
  expect(document.activeElement).toBe(recorder);
  expect(getAppState().isRecordingHotkey).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = ["KeyC"];
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.keysHeld = [];
    });
  });
  expect(getAppState().isRecordingHotkey).toBe(false);
  expect(
    document.querySelector('[aria-label="Shortcut for Detailed"]'),
  ).not.toBeNull();
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [
      expect.objectContaining({ actionName: first.actionName, keys: ["KeyC"] }),
      expect.objectContaining({
        actionName: second.actionName,
        keys: ["KeyB"],
      }),
    ],
    expect.any(Object),
    [first, second],
  );
});

it("includes deferred style changes when Save is invoked while recording", async () => {
  const first = hotkey("switch-to-style:test", ["KeyA"]);
  const second = {
    id: "second",
    actionName: "switch-to-style:new",
    keys: ["KeyB"],
  };
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
    draft.hotkeyById.stored = first;
    draft.hotkeyById.second = second;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Shortcut for Concise"]',
  );
  if (!recorder) throw new Error("Missing style recorder");
  act(() => recorder.focus());
  act(() => {
    produceAppState((draft) => {
      // A newer in-memory value is not part of the draft's CAS baseline.
      draft.hotkeyById.second.keys = ["KeyN"];
      draft.toneById.new = {
        id: "new",
        name: "Detailed",
        sortOrder: 2,
        isDeprecated: false,
      } as (typeof draft.toneById)[string];
    });
  });
  expect(getAppState().hotkeyById.second.keys).toEqual(["KeyN"]);
  expect(getAppState().isRecordingHotkey).toBe(true);
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [
      expect.objectContaining({ actionName: first.actionName, keys: ["KeyA"] }),
      expect.objectContaining({
        actionName: second.actionName,
        keys: ["KeyB"],
      }),
    ],
    expect.any(Object),
    [first, second],
  );
});

it("does not revive a closed language draft when another recorder is active", () => {
  const original = hotkey("dictate", ["KeyA"]);
  const refreshed = hotkey("dictate", ["KeyB"]);
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("A");
  act(() => {
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = false;
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = refreshed;
      draft.isRecordingHotkey = true;
      draft.settings.dictationLanguageDialogOpen = true;
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("B");
});

it("does not revive a closed style draft when another recorder is active", () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const refreshed = hotkey("switch-to-style:test", ["KeyB"]);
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
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("A");
  act(() => {
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = false;
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = refreshed;
      draft.isRecordingHotkey = true;
      draft.settings.styleHotkeysDialogOpen = true;
    });
  });
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("B");
});

it("wraps the style load-error alert around its retry action", () => {
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "error";
    draft.tones.status = "success";
  });
  render(<StyleHotkeysDialog />);
  const alert = document.querySelector<HTMLElement>(
    '[data-testid="style-hotkeys-dialog-error"]',
  );
  const message = alert?.querySelector<HTMLElement>(".MuiAlert-message");
  if (!alert || !message) throw new Error("Style hotkey error not found");
  expect(getComputedStyle(alert).flexWrap).toBe("wrap");
  expect(getComputedStyle(message).flex).toBe("1 1 120px");
  expectShortcutRetryTouchTarget(button("Try again"));
});

it("keeps untouched conflicted drafts across unrelated successful refreshes", async () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const newer = hotkey("switch-to-style:test", ["KeyB"]);
  mocks.replace.mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"));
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
  await act(async () => button("Save").click());
  expect(button("Save").disabled).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = newer;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("A");
  expect(button("Save").disabled).toBe(true);
});

it("keeps an untouched conflicted language draft until explicit reload", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const newer = hotkey("dictate", ["KeyB"]);
  mocks.saveLanguages.mockRejectedValueOnce(
    new Error("DICTATION_HOTKEYS_CHANGED"),
  );
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  await act(async () => button("Save").click());
  expect(button("Save").disabled).toBe(true);
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
  });
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = newer;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("A");
  expect(button("Save").disabled).toBe(true);
});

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

it("keeps the style draft until the user explicitly reloads, including after a failed reload", async () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const newer = hotkey("switch-to-style:test", ["KeyB"]);
  mocks.replace.mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"));
  mocks.load
    .mockImplementationOnce(async () => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      });
      return false;
    })
    .mockImplementationOnce(async () => {
      produceAppState((draft) => {
        draft.hotkeyById.stored = newer;
        draft.settings.hotkeysStatus = "success";
      });
      return true;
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
  expect(mocks.load).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
  expect(document.body.textContent).toContain(
    "Reloading replaces your unsaved edits.",
  );
  expect(button("Save").disabled).toBe(true);
  expect(
    document.querySelector('[aria-label="Clear style hotkey"]'),
  ).toBeNull();
  expectShortcutRetryTouchTarget(button("Reload shortcuts"));
  const conflictAlert = document.querySelector<HTMLElement>(
    '[data-testid="shortcut-group-conflict"]',
  );
  const conflictMessage =
    conflictAlert?.querySelector<HTMLElement>(".MuiAlert-message");
  if (!conflictAlert || !conflictMessage)
    throw new Error("Conflict alert missing");
  expect(getComputedStyle(conflictAlert).flexWrap).toBe("wrap");
  expect(getComputedStyle(conflictMessage).flex).toBe("1 1 120px");
  const styleName = [...document.querySelectorAll("p")].find(
    (element) => element.textContent === "Concise",
  );
  if (!styleName?.parentElement) throw new Error("Style name missing");
  expect(getComputedStyle(styleName.parentElement).flex).toBe("1 1 120px");

  await act(async () => button("Reload shortcuts").click());
  expect(document.body.textContent).toContain("Could not load shortcuts");
  expect(button("Save").disabled).toBe(true);
  expect(
    document.querySelector('[aria-label="Clear style hotkey"]'),
  ).toBeNull();
  expectShortcutRetryTouchTarget(button("Try again"));

  await act(async () => button("Try again").click());
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("B");
  expect(button("Save").disabled).toBe(false);
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenLastCalledWith(
    "switch-to-style:",
    [newer],
    expect.any(Object),
    [newer],
  );
});

it("keeps the language draft and warns about partial saves until the user reloads", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const newer = hotkey("dictate", ["KeyB"]);
  mocks.saveLanguages.mockRejectedValueOnce(
    new Error("DICTATION_HOTKEYS_CHANGED"),
  );
  let finishReload: () => void = () => {
    throw new Error("Reload did not start");
  };
  mocks.load.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "loading";
        });
        finishReload = () => {
          produceAppState((draft) => {
            draft.hotkeyById.stored = newer;
            draft.settings.hotkeysStatus = "success";
          });
          resolve(true);
        };
      }),
  );
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  act(() => button("Add language").click());
  await act(async () => button("Save").click());
  expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
  expect(document.body.textContent).toContain(
    "Some language changes may already be saved.",
  );
  expect(button("Save").disabled).toBe(true);
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).not.toBeNull();
  expect(mocks.load).not.toHaveBeenCalled();

  act(() => button("Reload shortcuts").click());
  expect(button("Reload shortcuts").disabled).toBe(true);
  expect(button("Save").disabled).toBe(true);
  await act(async () => finishReload());
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("B");
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).toBeNull();
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenLastCalledWith(
    [expect.objectContaining({ hotkeyKeys: ["KeyB"] })],
    expect.any(String),
    expect.any(String),
    [newer],
    false,
  );
});

it("retries a language activation failure against the group that already committed", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const committed = [
    original,
    {
      id: "extra",
      actionName: "additional-language:fr",
      keys: ["KeyB"],
    },
  ];
  mocks.saveLanguages.mockRejectedValueOnce(
    new DictationHotkeyActivationError(committed, new Error("native failed")),
  );
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  act(() => button("Add language").click());
  await act(async () => button("Save").click());
  expect(document.body.textContent).toContain("Some changes may be saved");
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).not.toBeNull();

  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenLastCalledWith(
    expect.any(Array),
    expect.any(String),
    expect.any(String),
    committed,
    false,
  );
});

it("does not let a closed dialog's reload interfere with a reopened dialog's reload", async () => {
  const original = hotkey("dictate", ["KeyA"]);
  const newer = hotkey("dictate", ["KeyC"]);
  const fresh = hotkey("dictate", ["KeyD"]);
  let finishOldReload: () => void = () => {
    throw new Error("Old reload did not start");
  };
  let finishNewReload: () => void = () => {
    throw new Error("New reload did not start");
  };
  mocks.saveLanguages
    .mockRejectedValueOnce(new Error("DICTATION_HOTKEYS_CHANGED"))
    .mockRejectedValueOnce(new Error("DICTATION_HOTKEYS_CHANGED"));
  mocks.load
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          produceAppState((draft) => {
            draft.settings.hotkeysStatus = "loading";
          });
          finishOldReload = () => resolve(false);
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          produceAppState((draft) => {
            draft.settings.hotkeysStatus = "loading";
          });
          finishNewReload = () => {
            produceAppState((draft) => {
              draft.hotkeyById.stored = fresh;
              draft.settings.hotkeysStatus = "success";
            });
            resolve(true);
          };
        }),
    );
  produceAppState((draft) => {
    draft.settings.dictationLanguageDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.hotkeyById.stored = original;
  });
  render(<DictationLanguageDialog />);
  act(() => button("Add language").click());
  await act(async () => button("Save").click());
  act(() => button("Reload shortcuts").click());
  act(() => button("Cancel").click());
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyById.stored = newer;
      draft.settings.hotkeysStatus = "success";
      draft.settings.dictationLanguageDialogOpen = true;
    }),
  );
  act(() => button("Add language").click());
  await act(async () => button("Save").click());
  expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
  act(() => button("Reload shortcuts").click());
  expect(button("Reload shortcuts").disabled).toBe(true);
  await act(async () => finishOldReload());
  expect(button("Reload shortcuts").disabled).toBe(true);
  expect(button("Save").disabled).toBe(true);
  expect(document.body.textContent).not.toContain("Could not load shortcuts");
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("C");
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).not.toBeNull();
  await act(async () => finishNewReload());
  expect(
    document.querySelector('[aria-label="Hotkey for language 1"]')?.textContent,
  ).toContain("D");
  expect(
    document.querySelector('[aria-label="Hotkey for language 2"]'),
  ).toBeNull();
  expect(button("Save").disabled).toBe(false);
  await act(async () => button("Save").click());
  expect(mocks.saveLanguages).toHaveBeenLastCalledWith(
    [expect.objectContaining({ hotkeyKeys: ["KeyD"] })],
    expect.any(String),
    expect.any(String),
    [fresh],
    false,
  );
});

it("does not accept a superseded style reload as permission to replace the draft", async () => {
  const original = hotkey("switch-to-style:test", ["KeyA"]);
  const newer = hotkey("switch-to-style:test", ["KeyB"]);
  let finishOldReload: () => void = () => {
    throw new Error("Reload did not start");
  };
  mocks.replace.mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"));
  mocks.load
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          produceAppState((draft) => {
            draft.settings.hotkeysStatus = "loading";
          });
          finishOldReload = () => resolve(false);
        }),
    )
    .mockImplementationOnce(async () => {
      produceAppState((draft) => {
        draft.hotkeyById.stored = newer;
        draft.settings.hotkeysStatus = "success";
      });
      return true;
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
  act(() => button("Reload shortcuts").click());
  // A different read is still in flight when the first one is superseded.
  await act(async () => finishOldReload());
  expect(button("Save").disabled).toBe(true);
  expect(document.body.textContent).toContain("Could not load shortcuts");
  expect(
    document.querySelector('[aria-label="Clear style hotkey"]'),
  ).toBeNull();

  act(() => {
    produceAppState((draft) => {
      draft.hotkeyById.stored = newer;
      draft.settings.hotkeysStatus = "success";
    });
  });
  expect(button("Save").disabled).toBe(true);
  await act(async () => button("Try again").click());
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]')?.textContent,
  ).toContain("B");
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenLastCalledWith(
    "switch-to-style:",
    [newer],
    expect.any(Object),
    [newer],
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
    false,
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
    false,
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

it("fills styles arriving during a recording from the edited draft's baseline after blur", async () => {
  const first = hotkey("switch-to-style:test", ["KeyA"]);
  const second = {
    id: "second",
    actionName: "switch-to-style:new",
    keys: ["KeyB"],
  };
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
    draft.hotkeyById.stored = first;
    draft.hotkeyById.second = second;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Shortcut for Concise"]',
  );
  if (!recorder) throw new Error("Missing style recorder");
  act(() => recorder.focus());
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyById.second.keys = ["KeyN"];
      draft.toneById.new = {
        id: "new",
        name: "Detailed",
        sortOrder: 2,
        isDeprecated: false,
      } as (typeof draft.toneById)[string];
      draft.keysHeld = ["KeyC"];
    }),
  );
  act(() =>
    produceAppState((draft) => {
      draft.keysHeld = [];
    }),
  );
  expect(
    document.querySelector('[aria-label="Shortcut for Detailed"]')?.textContent,
  ).toContain("B");
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [
      expect.objectContaining({ actionName: first.actionName, keys: ["KeyC"] }),
      second,
    ],
    expect.any(Object),
    [first, second],
  );
});

it.each(["language", "style"] as const)(
  "keeps an edited %s draft visible but prevents Save during a shortcut refresh",
  async (kind) => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "success";
      draft.tones.status = "success";
      if (kind === "language") {
        draft.settings.dictationLanguageDialogOpen = true;
        draft.hotkeyById.stored = hotkey("dictate", ["KeyA"]);
      } else {
        draft.settings.styleHotkeysDialogOpen = true;
        draft.hotkeyById.stored = hotkey("switch-to-style:test", ["KeyA"]);
        draft.toneById.test = {
          id: "test",
          name: "Concise",
          sortOrder: 1,
          isDeprecated: false,
        } as (typeof draft.toneById)[string];
      }
    });
    render(
      kind === "language" ? (
        <DictationLanguageDialog />
      ) : (
        <StyleHotkeysDialog />
      ),
    );
    if (kind === "language") act(() => button("Add language").click());
    else
      act(() =>
        document
          .querySelector<HTMLButtonElement>('[aria-label="Clear style hotkey"]')
          ?.click(),
      );
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
      }),
    );
    expect(button("Save").disabled).toBe(true);
    expect(document.body.textContent).toContain("Loading shortcuts");
    if (kind === "language")
      expect(
        document.querySelector('[aria-label="Hotkey for language 2"]'),
      ).not.toBeNull();
    else
      expect(
        document.querySelector('[aria-label="Shortcut for Concise"]'),
      ).not.toBeNull();
    await act(async () => button("Save").click());
    expect(
      kind === "language" ? mocks.saveLanguages : mocks.replace,
    ).not.toHaveBeenCalled();
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "success";
      }),
    );
    expect(button("Save").disabled).toBe(false);
    await act(async () => button("Save").click());
    if (kind === "language")
      expect(mocks.saveLanguages).toHaveBeenCalledWith(
        expect.arrayContaining([expect.any(Object), expect.any(Object)]),
        expect.any(String),
        expect.any(String),
        expect.any(Array),
        false,
      );
    else
      expect(mocks.replace).toHaveBeenCalledWith(
        "switch-to-style:",
        [],
        expect.any(Object),
        expect.any(Array),
      );
  },
);

it("applies renamed and deleted tones after a recorder blurs without capturing a key", async () => {
  const first = hotkey("switch-to-style:test", ["KeyA"]);
  const second = {
    id: "second",
    actionName: "switch-to-style:gone",
    keys: ["KeyB"],
  };
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
    draft.hotkeyById.stored = first;
    draft.hotkeyById.second = second;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
    draft.toneById.gone = {
      id: "gone",
      name: "Removed",
      sortOrder: 2,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  render(<StyleHotkeysDialog />);
  const recorder = document.querySelector<HTMLElement>(
    '[aria-label="Shortcut for Concise"]',
  );
  if (!recorder) throw new Error("Missing style recorder");
  act(() => recorder.focus());
  act(() =>
    produceAppState((draft) => {
      draft.toneById.test.name = "Renamed";
      delete draft.toneById.gone;
    }),
  );
  expect(
    document.querySelector('[aria-label="Shortcut for Concise"]'),
  ).not.toBeNull();
  expect(
    document.querySelector('[aria-label="Shortcut for Removed"]'),
  ).not.toBeNull();
  act(() => recorder.blur());
  expect(
    document.querySelector('[aria-label="Shortcut for Renamed"]')?.textContent,
  ).toContain("A");
  expect(
    document.querySelector('[aria-label="Shortcut for Removed"]'),
  ).toBeNull();
  await act(async () => button("Save").click());
  expect(mocks.replace).toHaveBeenCalledWith(
    "switch-to-style:",
    [first],
    expect.any(Object),
    [first, second],
  );
});
