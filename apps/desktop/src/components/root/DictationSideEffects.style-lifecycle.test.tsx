// @vitest-environment jsdom
import type { AppTarget, Tone, User } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  invokeMock,
  appTargetRepo,
  userRepo,
  userPreferencesRepo,
  storageRepo,
  transcriptionRepo,
  holdControllers,
} = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  appTargetRepo: {
    listAppTargets: vi.fn<() => Promise<AppTarget[]>>(),
    upsertAppTarget: vi.fn(),
  },
  userRepo: {
    setMyUser: vi.fn<(user: User) => Promise<User>>(),
    getMyUser: vi.fn<() => Promise<User | null>>(),
  },
  userPreferencesRepo: {
    getUserPreferences: vi.fn(async () => null),
    setUserPreferences: vi.fn(),
  },
  storageRepo: { getString: vi.fn(async () => null), setString: vi.fn() },
  transcriptionRepo: {
    createTranscription: vi.fn(async (row: { id: string }) => ({
      transcription: row,
      evictedIds: [],
    })),
  },
  /** The live controls the component hands to the dictation hotkey. */
  holdControllers: new Map<string, { toggle: () => void }>(),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/plugin-os", () => ({
  platform: () => "linux",
}));
vi.mock("../../router", () => ({
  getBrowserRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("../../hooks/tauri.hooks", () => ({
  useTauriListen: () => {},
}));
vi.mock("../../hooks/toast.hooks", () => ({
  useToastAction: () => {},
}));
vi.mock("../../hooks/hotkey.hooks", () => ({
  useHotkeyFire: () => {},
  useHotkeyFireMany: () => {},
  useHotkeyHold: (options: { actionName: string; controller: unknown }) => {
    holdControllers.set(
      options.actionName,
      options.controller as { toggle: () => void },
    );
  },
  useHotkeyHoldMany: () => {},
}));
vi.mock("../../utils/window.utils", () => ({
  surfaceMainWindow: vi.fn(),
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: (_name: string, fn: () => unknown) => fn(),
  }),
}));
vi.mock("../../actions/transcriptions.actions", () => ({
  scheduleAutomaticPostProcessEditRetry: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getAppTargetRepo: () => appTargetRepo,
  getUserRepo: () => userRepo,
  getUserPreferencesRepo: () => userPreferencesRepo,
  getStorageRepo: () => storageRepo,
  getTranscriptionRepo: () => transcriptionRepo,
}));
vi.mock("../../sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions")>();
  return {
    ...actual,
    createTranscriptionSession: () => ({
      supportsStreaming: () => false,
      setInterimResultCallback: () => {},
      onBeforeRecordingStart: async () => {},
      onRecordingStart: async () => {},
      finalize: async () => ({
        rawTranscript: "hello there",
        metadata: {},
        warnings: [],
      }),
      cleanup: () => {},
    }),
  };
});

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { theme } from "../../theme";
import {
  applyInDictationStyleSwitch,
  applyWritingStyleSelection,
} from "../../actions/tone.actions";
import { getManuallySelectedToneId } from "../../utils/tone.utils";
import { normalizeAppTargetId } from "../../utils/apptarget.utils";
import { DICTATE_HOTKEY } from "../../utils/keyboard.utils";
import { LOCAL_USER_ID } from "../../utils/user.utils";
import { DictationSideEffects } from "./DictationSideEffects";

ensureUiHarness();

const SLACK = normalizeAppTargetId("Slack");
const GMAIL = normalizeAppTargetId("Gmail");

const appTarget = (
  id: string,
  name: string,
  toneId: string | null,
): AppTarget => ({
  id,
  name,
  createdAt: "2026-01-01T00:00:00.000Z",
  toneId,
  // A registered icon makes the start-time registration a no-op, so the
  // remembered style the test seeds survives the focused-app lookup.
  iconPath: `/icons/${id}.png`,
  pasteKeybind: null,
  insertionMethod: null,
  typingSpeedMs: null,
});

const tone = (id: string, name: string): Tone => ({
  id,
  name,
  promptTemplate: "",
  isSystem: true,
  createdAt: 0,
  sortOrder: 0,
});

const seedState = (selectedToneId: string) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById = {
    default: tone("default", "Polished"),
    email: tone("email", "Email"),
    chat: tone("chat", "Chat"),
  };
  state.userById[LOCAL_USER_ID] = {
    id: LOCAL_USER_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "Tester",
    onboarded: true,
    playInteractionChime: false,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
    stylingMode: "manual",
    selectedToneId,
    activeToneIds: ["default", "email", "chat"],
  } as User;
  state.settings.aiTranscription.mode = "local";
  state.appTargetById[SLACK] = appTarget(SLACK, "Slack", "default");
  state.appTargetById[GMAIL] = appTarget(GMAIL, "Gmail", "email");
  setAppState(state, true);
};

const focusApp = (name: string) => {
  invokeMock.mockImplementation(async (command) => {
    if (command === "get_current_app_info") return { appName: name };
    if (command === "recording_generation") return 1;
    if (command === "start_recording") {
      return { handle: "handle-1", sampleRate: 16000 };
    }
    if (command === "stop_recording") {
      return { samples: [0.1, 0.2, 0.3, 0.4], sampleRate: 16000 };
    }
    return undefined;
  });
};

const displayedToneId = () => getManuallySelectedToneId(getAppState());
const storedToneId = (id: string) =>
  getAppState().appTargetById[id]?.toneId ?? null;

describe("DictationSideEffects writing style lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  const control = () => {
    const held = holdControllers.get(DICTATE_HOTKEY);
    if (!held) throw new Error("The dictation control was not registered");
    return held;
  };

  const press = () => {
    act(() => {
      control().toggle();
    });
  };

  const waitForRecording = () =>
    vi.waitFor(
      () => expect(getAppState().activeRecordingMode).toBe("dictate"),
      { timeout: 5_000 },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    holdControllers.clear();
    seedState("default");
    focusApp("Slack");
    appTargetRepo.listAppTargets.mockImplementation(async () =>
      Object.values(getAppState().appTargetById),
    );
    appTargetRepo.upsertAppTarget.mockImplementation(
      async (params: Omit<AppTarget, "createdAt">) => ({
        ...params,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    userRepo.setMyUser.mockImplementation(async (user) => user);
    userRepo.getMyUser.mockResolvedValue(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(DictationSideEffects),
          ),
        ),
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("keeps the style the user picked when the app remembers another", async () => {
    await applyWritingStyleSelection("email");

    press();
    await waitForRecording();

    expect(displayedToneId()).toBe("email");
    expect(storedToneId(SLACK)).toBe("default");
  });

  it("writes the take's style back to the app when the take stops", async () => {
    await applyWritingStyleSelection("email");

    press();
    await waitForRecording();
    press();

    await vi.waitFor(() => expect(storedToneId(SLACK)).toBe("email"), {
      timeout: 5_000,
    });
    await vi.waitFor(
      () => expect(transcriptionRepo.createTranscription).toHaveBeenCalled(),
      { timeout: 5_000 },
    );
    expect(
      transcriptionRepo.createTranscription.mock.calls[0]?.[0],
    ).toMatchObject({ rawTranscript: "hello there" });
  });

  it("adopts the app's remembered style when nothing protects the choice", async () => {
    focusApp("Gmail");

    press();
    await waitForRecording();

    expect(displayedToneId()).toBe("email");
    expect(storedToneId(GMAIL)).toBe("email");
  });

  it("saves a switch made while recording to the app", async () => {
    press();
    await waitForRecording();
    expect(displayedToneId()).toBe("default");

    await applyInDictationStyleSwitch({ channel: "hotkey", toneId: "chat" });
    press();

    await vi.waitFor(() => expect(storedToneId(SLACK)).toBe("chat"), {
      timeout: 5_000,
    });
  });
});
