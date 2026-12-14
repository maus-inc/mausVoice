// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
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

  it("bounds the password fields at the native code-point limit", async () => {
    openDialog();
    render();

    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(passwords).toHaveLength(2);
    for (const input of passwords) {
      expect(input.hasAttribute("maxlength")).toBe(false);
      expect(input.required).toBe(true);
    }
    await setInput(passwords[0], "😀".repeat(1025));
    expect(Array.from(passwords[0].value)).toHaveLength(1024);
  });

  it("requires a destination and matching passwords before creating", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "backup_pick_destination"
        ? Promise.resolve({
            path: "/tmp/profile.mvbackup",
            replaceExisting: false,
          })
        : Promise.resolve(undefined),
    );
    openDialog();
    render();

    const create = button("Create backup") as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    expect(create.disabled).toBe(true);

    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    expect(create.disabled).toBe(false);
    expect(getAppState().settings.createBackupDialogOpen).toBe(true);
  });

  it("passes the models choice to the create command", async () => {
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
    openDialog();
    render();

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");

    const models = document.querySelector<HTMLInputElement>('[role="switch"]');
    expect(models?.checked).toBe(true);
    await act(async () => models?.click());
    expect(models?.checked).toBe(false);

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

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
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

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());
    await vi.waitFor(() => {
      expect(button("Cancel backup")).toBeTruthy();
    });
    await act(async () => button("Cancel backup")?.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "mausVoice could not cancel the backup. It is still running.",
      );
    });
  });

  it("shows the saved path and clears the password after a successful create", async () => {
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
    openDialog();
    render();

    await act(async () => button("Choose")?.click());
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(
        "/tmp/profile.mvbackup",
      );
    });
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    await setInput(passwords[0], "correct horse");
    await setInput(passwords[1], "correct horse");
    await act(async () => button("Create backup")?.click());

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Backup saved");
      expect(document.body.textContent).toContain("/tmp/profile.mvbackup");
    });
    const status = document.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Backup saved");
    expect(document.activeElement).toBe(status);
    expect(
      document.querySelectorAll<HTMLInputElement>('input[type="password"]'),
    ).toHaveLength(0);

    await act(async () => button("Create another")?.click());
    expect(
      document.querySelectorAll<HTMLInputElement>('input[type="password"]'),
    ).toHaveLength(2);
    expect(
      document.querySelector<HTMLInputElement>("input[readonly]")?.value,
    ).toBe("");
    await act(async () => {});
  });
});
