// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { scopedRule } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { CreateBackupDialog } from "./CreateBackupDialog";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mocks.listen(...args),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

const createdResult = {
  path: "/tmp/profile.mvbackup",
  sizeBytes: 2048,
  counts: {
    transcriptions: 3,
    recordings: 2,
    missingRecordings: 0,
    dictionaryTerms: 1,
    tones: 2,
    apiKeys: 1,
    conversations: 0,
    chatMessages: 0,
    pairedDevices: 0,
    appTargets: 0,
    hotkeys: 0,
    dailyActivityDays: 0,
  },
  included: {
    database: true,
    frontend: true,
    recordings: true,
    assets: true,
    models: false,
    credentials: true,
  },
  warnings: [],
};

const openDialog = () => {
  produceAppState((draft) => {
    draft.settings.createBackupDialogOpen = true;
  });
};

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );

const setInput = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

const passwordInputs = () =>
  document.querySelectorAll<HTMLInputElement>('input[type="password"]');

const edgeRevealRule = (field: HTMLInputElement) => {
  const root = field.closest<HTMLElement>(".MuiOutlinedInput-root");
  return root ? scopedRule(root, "input::-ms-reveal") : "";
};

describe("CreateBackupDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    mocks.invoke.mockReset();
    mocks.listen.mockReset();
    mocks.listen.mockResolvedValue(() => undefined);
    mocks.invoke.mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(CreateBackupDialog),
        ),
      );
    });
  };

  const chooseDestination = async () => {
    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
  };

  const goToPasswordStep = async () => {
    await chooseDestination();
    await act(async () => button("Continue")?.click());
    await vi.waitFor(() => {
      expect(passwordInputs()).toHaveLength(2);
    });
  };

  const mockDestination = () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return Promise.resolve({
          path: "/tmp/profile.mvbackup",
          replaceExisting: false,
        });
      }
      if (command === "backup_create") {
        return Promise.resolve(createdResult);
      }
      return Promise.resolve(undefined);
    });
  };

  it("provides a named keyboard-focusable scroll region", () => {
    openDialog();
    render();
    const dialog = document.querySelector('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]')!;
    expect(region.tabIndex).toBe(0);
    const labelId = region.getAttribute("aria-labelledby");
    expect(labelId).toBe(dialog.getAttribute("aria-labelledby"));
    expect(document.getElementById(labelId!)?.textContent).toBe(
      "Create a backup",
    );
    act(() => region.focus());
    expect(document.activeElement).toBe(region);
  });

  it("bounds the password fields at the native code-point limit", async () => {
    mockDestination();
    openDialog();
    render();
    await goToPasswordStep();

    const passwords = passwordInputs();
    for (const input of passwords) {
      expect(input.hasAttribute("maxlength")).toBe(false);
      expect(input.required).toBe(true);
    }
    await setInput(passwords[0], "\u{10400}".repeat(1025));
    expect(Array.from(passwords[0].value)).toHaveLength(1024);
  });

  it("does not open a second picker while the first is pending", async () => {
    let resolvePick:
      ((value: { path: string; replaceExisting: boolean }) => void) | undefined;
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return new Promise((resolve) => {
          resolvePick = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();

    const chooseButton = button("Choose") as HTMLButtonElement;
    await act(async () => chooseButton.click());
    expect(chooseButton.disabled).toBe(true);

    await act(async () => chooseButton.click());
    expect(
      mocks.invoke.mock.calls.filter(
        ([command]) => command === "backup_pick_destination",
      ),
    ).toHaveLength(1);

    await act(async () =>
      resolvePick?.({
        path: "/tmp/profile.mvbackup",
        replaceExisting: false,
      }),
    );
    await vi.waitFor(() => expect(chooseButton.disabled).toBe(false));
    expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
      "/tmp/profile.mvbackup",
    );
  });

  it("requires a destination and matching passwords before creating", async () => {
    mockDestination();
    openDialog();
    render();

    const continueButton = button("Continue") as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);

    await chooseDestination();
    expect(continueButton.disabled).toBe(false);

    await act(async () => continueButton.click());
    await vi.waitFor(() => expect(passwordInputs()).toHaveLength(2));

    const create = button("Create backup") as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    expect(create.disabled).toBe(false);
    expect(getAppState().settings.createBackupDialogOpen).toBe(true);
  });

  it("passes the models choice to the create command", async () => {
    mockDestination();
    openDialog();
    render();

    const models = document.querySelector<HTMLInputElement>('[role="switch"]');
    expect(models?.checked).toBe(true);
    await act(async () => models?.click());
    expect(models?.checked).toBe(false);

    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");

    await act(async () => button("Create backup")?.click());

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("backup_create", {
        request: expect.objectContaining({ includeModels: false }),
      });
    });
  });

  it("passes the overwrite approval returned by the save dialog", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return Promise.resolve({
          path: "/tmp/profile.mvbackup",
          replaceExisting: true,
        });
      }
      if (command === "backup_create") {
        return Promise.resolve(createdResult);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("backup_create", {
        request: expect.objectContaining({ replaceExisting: true }),
      });
    });
  });

  it("reports a cancellation the backend rejects", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return Promise.resolve({
          path: "/tmp/profile.mvbackup",
          replaceExisting: false,
        });
      }
      if (command === "backup_create") {
        return new Promise(() => undefined);
      }
      if (command === "backup_cancel") {
        return Promise.reject(new Error("cancel failed"));
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());
    await vi.waitFor(() => {
      expect(button("Stop backup")).toBeTruthy();
    });
    await act(async () => button("Stop backup")?.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "mausVoice could not stop the backup. It is still running.",
      );
    });
  });

  it("does not report a cancel when the backend says nothing is running", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return Promise.resolve({
          path: "/tmp/profile.mvbackup",
          replaceExisting: false,
        });
      }
      if (command === "backup_create") {
        return new Promise(() => undefined);
      }
      if (command === "backup_cancel") {
        return Promise.resolve(false);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());
    await vi.waitFor(() => {
      expect(button("Stop backup")).toBeTruthy();
    });
    await act(async () => button("Stop backup")?.click());

    expect(document.body.textContent).not.toContain(
      "mausVoice could not stop the backup. It is still running.",
    );
  });

  it("shows the saved path and clears the password after a successful create", async () => {
    mockDestination();
    openDialog();
    render();
    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Backup ready");
      expect(document.body.textContent).toContain("/tmp/profile.mvbackup");
    });
    const status = document.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Backup ready");
    expect(document.activeElement?.textContent).toContain("Backup ready");
    expect(passwordInputs()).toHaveLength(0);

    await act(async () => button("Create another")?.click());
    expect(passwordInputs()).toHaveLength(0);
    expect(
      document.querySelector<HTMLInputElement>("input[readonly]")?.value,
    ).toBe("");
    await act(async () => {});
  });

  it("keeps each password reveal independent and masks an emptied field", async () => {
    mockDestination();
    openDialog();
    render();
    await goToPasswordStep();

    const [first, second] = [
      ...document.querySelectorAll<HTMLInputElement>("input"),
    ];
    expect(first.type).toBe("password");
    expect(edgeRevealRule(first)).toContain("display:none");
    expect(edgeRevealRule(second)).toContain("display:none");
    const showPassword = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Show password"]',
    );
    await act(async () => showPassword?.click());
    expect(first.type).toBe("text");
    expect(second.type).toBe("password");

    await setInput(first, "correct horse");
    await setInput(first, "");
    await vi.waitFor(() => {
      expect(first.type).toBe("password");
    });
  });

  it("shows missing recordings even when another warning names a recording", async () => {
    const resultWithMissing = {
      ...createdResult,
      counts: { ...createdResult.counts, missingRecordings: 1 },
      warnings: ["Skipped recording-preferences.json."],
    };
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_destination") {
        return Promise.resolve({
          path: "/tmp/profile.mvbackup",
          replaceExisting: false,
        });
      }
      if (command === "backup_create") {
        return Promise.resolve(resultWithMissing);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await goToPasswordStep();
    const passwords = passwordInputs();
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Backup ready");
    });
    expect(document.body.textContent).toContain(
      "1 recording was already missing when this backup was made.",
    );
    expect(document.body.textContent).toContain(
      "Skipped recording-preferences.json.",
    );
  });
});
