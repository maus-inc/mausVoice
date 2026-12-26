// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { scopedRule } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { RestoreBackupDialog } from "./RestoreBackupDialog";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  releaseLocalDataGate: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  beginLocalDataRestore: vi.fn(async () => mocks.releaseLocalDataGate),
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

const openDialog = () => {
  produceAppState((draft) => {
    draft.settings.restoreBackupDialogOpen = true;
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

const chooseArchiveAndInspect = async () => {
  await act(async () => button("Choose")?.click());
  await vi.waitFor(() => {
    expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
      "/tmp/profile.mvbackup",
    );
  });
  await setInput(
    document.querySelector<HTMLInputElement>('input[type="password"]')!,
    "correct horse",
  );
  await act(async () => button("Open backup")?.click());
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain("Review this backup");
  });
};

const confirmRestore = async () => {
  const confirmation = [
    ...document.querySelectorAll<HTMLInputElement>("input"),
  ].at(-1)!;
  await setInput(confirmation, "restore");
  const restore = button("Restore backup") as HTMLButtonElement;
  expect(restore.disabled).toBe(false);
  return restore;
};

const preview = {
  formatVersion: 1,
  appVersion: "0.1.6",
  sourcePlatform: "linux",
  createdAt: "2026-01-02T03:04:05Z",
  included: {
    database: true,
    frontend: true,
    recordings: true,
    assets: true,
    models: false,
    credentials: true,
  },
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
  databaseSchemaVersion: 101,
  databaseSchemaSupported: true,
  archiveSizeBytes: 4096,
  archiveModifiedMs: 1_700_000_000_000,
  archiveSha256: "a".repeat(64),
  compatibilityWarnings: [],
  credentialIssues: [],
};

describe("RestoreBackupDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    window.sessionStorage.clear();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    mocks.invoke.mockReset();
    mocks.listen.mockReset();
    mocks.releaseLocalDataGate.mockReset();
    mocks.listen.mockResolvedValue(() => undefined);
    mocks.invoke.mockResolvedValue(undefined);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: vi.fn() },
    });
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
          createElement(RestoreBackupDialog),
        ),
      );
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
      "Restore from a backup",
    );
    act(() => region.focus());
    expect(document.activeElement).toBe(region);
  });

  it("hides the Edge reveal control on the archive password field", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });

    const field = document.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    const fieldRoot = field?.closest<HTMLElement>(".MuiOutlinedInput-root");
    if (!fieldRoot) throw new Error("Expected the password field root");
    expect(scopedRule(fieldRoot, "input::-ms-reveal")).toContain(
      "display:none",
    );
  });

  it("shows the archive contents and requires the typed confirmation", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve(preview);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();

    const region = document.querySelector('[role="region"]')!;
    const confirmation = region.querySelector<HTMLInputElement>(
      'input[aria-label="Confirmation phrase"]',
    );
    expect(confirmation).not.toBeNull();

    expect(
      [...document.querySelectorAll("section h4")].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["History", "Library", "Setup"]);

    const restore = button("Restore backup") as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    await confirmRestore();
  });

  it("blocks inspection while a restart is required", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      return Promise.resolve(undefined);
    });
    window.sessionStorage.setItem("mausvoice.restoreRestartRequired", "1");
    openDialog();
    render();

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    await setInput(
      document.querySelector<HTMLInputElement>('input[type="password"]')!,
      "correct horse",
    );

    expect(document.body.textContent).toContain(
      "Restart mausVoice before restoring another backup.",
    );
    expect((button("Open backup") as HTMLButtonElement).disabled).toBe(true);
  });

  it("returns to the file step with the password intact when the file changes", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve(preview);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();

    await act(async () => button("Back")?.click());

    expect(document.body.textContent).toContain("Open a backup");
    expect(
      document.querySelector<HTMLInputElement>('input[type="password"]')?.value,
    ).toBe("correct horse");
    expect((button("Open backup") as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps restore disabled when the archive has no database", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve({
          ...preview,
          included: { ...preview.included, database: false },
          compatibilityWarnings: [
            "This backup does not contain a database and cannot be restored.",
          ],
        });
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();

    const confirmation = [
      ...document.querySelectorAll<HTMLInputElement>("input"),
    ].at(-1)!;
    await setInput(confirmation, "restore");
    const restore = button("Restore backup") as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
  });

  it("keeps restore disabled when the database schema is newer than this build", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve({
          ...preview,
          databaseSchemaSupported: false,
          compatibilityWarnings: [
            "This backup was created by a newer version of mausVoice. Update the app before restoring it.",
          ],
        });
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();

    const confirmation = [
      ...document.querySelectorAll<HTMLInputElement>("input"),
    ].at(-1)!;
    await setInput(confirmation, "restore");
    const restore = button("Restore backup") as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
  });

  it("keeps the browser gate closed when automatic rollback also fails", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve(preview);
      }
      if (command === "backup_restore") {
        return Promise.reject(
          new Error("Restore failed. Automatic rollback also failed."),
        );
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();
    const restore = await confirmRestore();
    await act(async () => restore.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Automatic rollback also failed.",
      );
    });
    expect(mocks.releaseLocalDataGate).not.toHaveBeenCalled();
    expect(window.location.reload).not.toHaveBeenCalled();
  });

  it("does not report a failed cancel before the native restore starts", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return new Promise(() => undefined);
      }
      if (command === "backup_cancel") {
        return Promise.resolve(false);
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    await setInput(
      document.querySelector<HTMLInputElement>('input[type="password"]')!,
      "correct horse",
    );
    await act(async () => button("Open backup")?.click());
    await vi.waitFor(() => {
      expect(button("Stop")).toBeTruthy();
    });
    await act(async () => button("Stop")?.click());
    await act(async () => undefined);

    expect(document.body.textContent).not.toContain(
      "mausVoice could not cancel the restore. It is still running.",
    );
  });

  it("reports a rejected cancel request while inspection continues", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return new Promise(() => undefined);
      }
      if (command === "backup_cancel") {
        return Promise.reject(new Error("cancel failed"));
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    await setInput(
      document.querySelector<HTMLInputElement>('input[type="password"]')!,
      "correct horse",
    );
    await act(async () => button("Open backup")?.click());
    await vi.waitFor(() => {
      expect(button("Stop")).toBeTruthy();
    });
    await act(async () => button("Stop")?.click());
    await act(async () => undefined);

    expect(document.body.textContent).toContain(
      "mausVoice could not cancel opening the backup. It is still checking the file.",
    );
    expect(button("Stop")).toBeTruthy();
  });

  it("releases the browser gate when the restore fails cleanly", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "backup_pick_archive") {
        return Promise.resolve("/tmp/profile.mvbackup");
      }
      if (command === "backup_inspect") {
        return Promise.resolve(preview);
      }
      if (command === "backup_restore") {
        return Promise.reject(new Error("The password is incorrect."));
      }
      return Promise.resolve(undefined);
    });
    openDialog();
    render();
    await chooseArchiveAndInspect();
    const restore = await confirmRestore();
    await act(async () => restore.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("The password is incorrect.");
    });
    expect(mocks.releaseLocalDataGate).toHaveBeenCalledTimes(1);
    expect(window.location.reload).toHaveBeenCalledOnce();
  });
});
