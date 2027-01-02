// @vitest-environment jsdom
import { latestSnackbarMessage } from "../../../test/helpers/snackbar";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { ThemeProvider } from "@mui/material";
import { theme } from "../../theme";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { MultiDeviceDialog } from "./MultiDeviceDialog";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../actions/remote-receiver.actions", () => ({
  refreshRemoteReceiverStatus: vi.fn().mockResolvedValue(undefined),
  startRemoteReceiver: vi.fn(),
  stopRemoteReceiver: vi.fn(),
}));
ensureUiHarness();

const expectDialogName = (dialog: HTMLElement, title: string) => {
  const titleId = dialog.getAttribute("aria-labelledby");
  expect(titleId).toBeTruthy();
  expect(document.getElementById(titleId!)?.textContent).toBe(title);
};

it("names switches, bounds its width and preserves composing device names", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expectDialogName(dialog, "Multi-device");
    const content = dialog.querySelector<HTMLElement>(
      ".MuiDialogContent-root",
    )!;
    expect(getComputedStyle(content).minWidth).toBe("min(360px, 100%)");
    expect(
      [...dialog.querySelectorAll('[role="switch"]')].map((e) =>
        e.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Receive transcript from another device",
      "Start receiver automatically",
      "Send transcript to another device",
    ]);
    const add = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Add device",
    )!;
    act(() => add.click());
    const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
    const pair = dialogs[dialogs.length - 1];
    expectDialogName(pair, "Add trusted device");
    for (const accessibleName of ["Device role", "Device platform"]) {
      const select = pair.querySelector<HTMLElement>(
        `[role="combobox"][aria-label="${accessibleName}"]`,
      )!;
      act(() =>
        select.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 0 }),
        ),
      );
      const listbox = document.querySelector<HTMLElement>("[role='listbox']")!;
      expect(listbox.getAttribute("aria-label")).toBe(accessibleName);
      await act(async () => {
        listbox.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(document.querySelector("[role='listbox']")).toBeNull();
      expect(pair.isConnected).toBe(true);
    }
    const save = [...pair.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Save",
    )!;
    await act(async () => save.click());
    expect(pair.querySelector('[role="alert"]')?.textContent).toBe(
      "Name, device ID, receiver address, and shared secret are required.",
    );
    const field = pair.querySelector<HTMLInputElement>("input")!;
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
      which: 27,
    });
    act(() => field.dispatchEvent(event));
    expect(pair.isConnected).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("names the active receiver selector and preserves a long receiver name", async () => {
  const receiverName = `Receiver ${"W".repeat(90)}`;
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
    draft.userPrefs = {
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "device-1",
    } as NonNullable<typeof draft.userPrefs>;
    draft.pairedRemoteDeviceById["device-1"] = {
      id: "device-1",
      name: receiverName,
      platform: "windows",
      role: "receiver",
      sharedSecret: "fixture",
      pairedAt: "2026-01-01T00:00:00Z",
      lastSeenAt: null,
      lastKnownAddress: null,
      trusted: true,
    };
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expectDialogName(dialog, "Multi-device");
    const select = dialog.querySelector<HTMLElement>('[role="combobox"]')!;
    expect(select.getAttribute("aria-label")).toBe("Active receiver");
    expect(select.textContent).toBe(receiverName);
    act(() =>
      select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    expect(
      document.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
    ).toBe("Active receiver");
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent === receiverName);
    expect(option).toBeDefined();
  } finally {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("blocks duplicate manual saves and dismissal until a failed write can be retried", async () => {
  const actions = await import("../../actions/paired-remote-device.actions");
  let rejectWrite: ((error: Error) => void) | undefined;
  const write = vi
    .spyOn(actions, "upsertPairedRemoteDevice")
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const main = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const add = [...main.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add device",
    )!;
    act(() => add.click());
    const pair = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].at(-1)!;
    const inputs = [...pair.querySelectorAll<HTMLInputElement>("input")];
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    for (const [field, value] of [
      [inputs[0], "Device"],
      [inputs[1], "device-1"],
      [inputs[4], "192.0.2.1:1234"],
      [inputs[5], "test-secret"],
    ] as const) {
      act(() => {
        setter.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const save = [...pair.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Save",
    )!;
    act(() => {
      save.focus();
      save.click();
      save.click();
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(pair.getAttribute("aria-busy")).toBe("true");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.textContent).toBe("Saving...");
    expect(inputs[0].disabled).toBe(true);
    const cancel = [...pair.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Cancel",
    )!;
    expect(cancel.disabled).toBe(true);
    act(() =>
      pair.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    const notificationsBeforeFailure = getAppState().snackbarCounter;
    await act(async () => {
      rejectWrite?.(new Error("write failed"));
      await Promise.resolve();
    });
    expect(pair.getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(save);
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(inputs[0].disabled).toBe(false);
    const saveFeedback = pair.querySelector<HTMLElement>('[role="alert"]')!;
    expect(saveFeedback.textContent).toContain(
      "Could not finish saving. Check your trusted devices before trying again.",
    );
    expect(saveFeedback.tabIndex).toBe(0);
    expect(pair.textContent).not.toContain("write failed");
    expect(getAppState().snackbarCounter).toBe(notificationsBeforeFailure);
    act(() => {
      setter.call(inputs[0], "Corrected device");
      inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(pair.querySelector('[role="alert"]')).toBeNull();
    write.mockImplementationOnce(async (device) => device);
    await act(async () => {
      save.click();
      await Promise.resolve();
    });
    expect(write).toHaveBeenCalledTimes(2);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    write.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("guards invite pairing against duplicate submission and permits retry", async () => {
  const actions = await import("../../actions/remote-pairing.actions");
  let rejectPairing: ((error: Error) => void) | undefined;
  const pairing = vi
    .spyOn(actions, "pairWithRemoteInvite")
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPairing = reject;
        }),
    );
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const main = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expectDialogName(main, "Multi-device");
    act(() =>
      [...main.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Import invite")!
        .click(),
    );
    const dialog = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].at(-1)!;
    expectDialogName(dialog, "Import pairing invite");
    const input = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setter.call(input, "fixture-invite");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Pair",
    )!;
    act(() => {
      button.focus();
      button.click();
      button.click();
    });
    expect(pairing).toHaveBeenCalledTimes(1);
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(input.disabled).toBe(true);
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    const notificationsBeforeFailure = getAppState().snackbarCounter;
    await act(async () => {
      rejectPairing?.(new Error("pairing failed"));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(button);
    expect(input.value).toBe("fixture-invite");
    expect(input.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBeNull();
    const pairingFeedback =
      dialog.querySelector<HTMLElement>('[role="alert"]')!;
    expect(pairingFeedback.textContent).toContain(
      "Pairing did not finish. Check trusted devices, the invite and receiver before retrying.",
    );
    expect(pairingFeedback.tabIndex).toBe(0);
    expect(dialog.textContent).not.toContain("pairing failed");
    expect(getAppState().snackbarCounter).toBe(notificationsBeforeFailure);
    act(() => {
      setter.call(input, "corrected-fixture-invite");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    pairing.mockResolvedValueOnce({
      id: "device-1",
      name: "Receiver",
      platform: "windows",
      role: "receiver",
      sharedSecret: "fixture",
      pairedAt: "2026-01-01T00:00:00Z",
      lastSeenAt: null,
      lastKnownAddress: null,
      trusted: true,
    });
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(pairing).toHaveBeenCalledTimes(2);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    pairing.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("sends only one transport test before the busy state renders and permits retry", async () => {
  const actions = await import("../../actions/remote-output.actions");
  let rejectSend: ((error: Error) => void) | undefined;
  const send = vi.spyOn(actions, "sendRemoteTestOutput").mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSend = reject;
      }),
  );
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
    draft.userPrefs = {
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "device-1",
    } as NonNullable<typeof draft.userPrefs>;
    draft.pairedRemoteDeviceById["device-1"] = {
      id: "device-1",
      name: "Receiver",
      platform: "windows",
      role: "receiver",
      sharedSecret: "fixture",
      pairedAt: "2026-01-01T00:00:00Z",
      lastSeenAt: null,
      lastKnownAddress: null,
      trusted: true,
    };
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const button = [...dialog.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Send test",
    )!;
    act(() => {
      button.click();
      button.click();
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    await act(async () => {
      rejectSend?.(new Error("fixture failure"));
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
    send.mockResolvedValueOnce(undefined);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    send.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("starts the receiver only once before busy state renders and permits retry", async () => {
  const actions = await import("../../actions/remote-receiver.actions");
  let rejectStart: ((error: Error) => void) | undefined;
  const stop = vi.mocked(actions.stopRemoteReceiver);
  const start = vi.mocked(actions.startRemoteReceiver).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectStart = reject;
      }),
  );
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const toggle = document.querySelector<HTMLInputElement>(
      '[role="switch"][aria-label="Receive transcript from another device"]',
    )!;
    act(() => {
      toggle.click();
      toggle.click();
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    expect(toggle.disabled).toBe(true);
    await act(async () => {
      rejectStart?.(new Error("fixture failure"));
      await Promise.resolve();
    });
    expect(toggle.disabled).toBe(false);
    start.mockRejectedValueOnce(new Error("retry failure"));
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    start.mockReset();
    stop.mockReset();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("rejects receiver ports outside the native transport range without saving", async () => {
  const actions = await import("../../actions/user-settings.actions");
  const savePort = vi
    .spyOn(actions, "setRemoteReceiverPort")
    .mockResolvedValue(undefined);
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
    draft.remoteReceiverStatus = {
      enabled: true,
      deviceId: "receiver",
      port: 3000,
    } as NonNullable<typeof draft.remoteReceiverStatus>;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="Auto"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setter.call(input, "65536");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const apply = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Apply",
    )!;
    await act(async () => {
      apply.click();
      await Promise.resolve();
    });
    expect(savePort).not.toHaveBeenCalled();
    expect(input.value).toBe("65536");
    expect(latestSnackbarMessage()).toBe(
      "Receiver port must be between 1 and 65535.",
    );
    act(() => {
      setter.call(input, "65535");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      apply.click();
      await Promise.resolve();
    });
    expect(savePort).toHaveBeenCalledWith(65535);
  } finally {
    savePort.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("does not apply the receiver port twice before rendering busy", async () => {
  const actions = await import("../../actions/user-settings.actions");
  let fail!: (error: Error) => void;
  const savePort = vi
    .spyOn(actions, "setRemoteReceiverPort")
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.multiDeviceDialogOpen = true;
    draft.remoteReceiverStatus = {
      enabled: true,
      deviceId: "receiver",
      port: 3000,
    } as NonNullable<typeof draft.remoteReceiverStatus>;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme}>
            <MultiDeviceDialog />
          </ThemeProvider>
        </IntlProvider>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="Auto"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setter.call(input, "4321");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const apply = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Apply",
    )!;
    act(() => {
      apply.click();
      apply.click();
    });
    expect(savePort).toHaveBeenCalledTimes(1);
    expect(apply.disabled).toBe(true);
    savePort.mockResolvedValueOnce(undefined);
    await act(async () => {
      fail(new Error("save failed"));
      await Promise.resolve();
    });
    expect(apply.disabled).toBe(false);
    expect(savePort).toHaveBeenNthCalledWith(2, null);
    savePort.mockResolvedValueOnce(undefined);
    await act(async () => {
      apply.click();
      await Promise.resolve();
    });
    expect(savePort).toHaveBeenCalledTimes(3);
  } finally {
    savePort.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it.each([
  "restored",
  "auto-port",
  "initial-save-failure",
  "stop-failure",
  "save-failure",
  "listener-failure",
  "wrong-listener",
  "clear",
  "clear-during-rollback",
] as const)(
  "handles receiver restart failure and %s recovery",
  async (scenario) => {
    const settings = await import("../../actions/user-settings.actions");
    const receiver = await import("../../actions/remote-receiver.actions");
    const gate = await import("../../utils/local-data-write-gate");
    let clearing = false;
    const clear = vi
      .spyOn(gate, "isLocalDataClearRequested")
      .mockImplementation(() => clearing);
    const oldStatus = {
      enabled: true,
      deviceId: "receiver",
      port: 3000,
    } as NonNullable<typeof INITIAL_APP_STATE.remoteReceiverStatus>;
    const order: string[] = [];
    const save = vi
      .spyOn(settings, "setRemoteReceiverPort")
      .mockImplementation(async (port) => {
        order.push(`save:${port}`);
        if (scenario === "save-failure" && port === 3000)
          throw new Error("rollback save failed");
        if (scenario === "clear-during-rollback" && port === 3000)
          clearing = true;
        produceAppState((draft) => {
          if (draft.userPrefs) draft.userPrefs.remoteReceiverPort = port;
        });
        if (scenario === "initial-save-failure" && port === 4321)
          throw new Error("save failed after write");
      });
    const stop = vi
      .mocked(receiver.stopRemoteReceiver)
      .mockImplementation(async () => {
        order.push("stop");
        if (scenario === "stop-failure")
          throw new Error("stop response failed");
        const status = { ...oldStatus, enabled: false, port: null };
        produceAppState((draft) => {
          draft.remoteReceiverStatus = status;
        });
        return status;
      });
    const start = vi
      .mocked(receiver.startRemoteReceiver)
      .mockImplementation(async (port) => {
        order.push(`start:${port}`);
        if (port === 4321) {
          if (scenario === "clear") clearing = true;
          throw new Error("bind failure");
        }
        if (scenario === "listener-failure") throw new Error("restore failed");
        if (scenario === "wrong-listener") return { ...oldStatus, port: 4321 };
        produceAppState((draft) => {
          draft.remoteReceiverStatus = oldStatus;
        });
        return oldStatus;
      });
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.multiDeviceDialogOpen = true;
      draft.remoteReceiverStatus = oldStatus;
      draft.userPrefs = {
        remoteReceiverPort: scenario === "auto-port" ? null : 3000,
      } as NonNullable<typeof draft.userPrefs>;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale="en" messages={en}>
            <ThemeProvider theme={theme}>
              <MultiDeviceDialog />
            </ThemeProvider>
          </IntlProvider>,
        ),
      );
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const input = dialog.querySelector<HTMLInputElement>(
        'input[placeholder="Auto"]',
      )!;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      act(() => {
        setter.call(input, "4321");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const apply = [...dialog.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Apply",
      )!;
      await act(async () => {
        apply.click();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      expect(order).toEqual(
        scenario === "initial-save-failure"
          ? ["save:4321", "save:3000"]
          : scenario === "auto-port"
            ? ["save:4321", "stop", "start:4321", "save:null", "start:3000"]
            : scenario === "stop-failure"
              ? ["save:4321", "stop", "save:3000", "start:3000"]
              : scenario === "clear"
                ? ["save:4321", "stop", "start:4321"]
                : scenario === "clear-during-rollback"
                  ? ["save:4321", "stop", "start:4321", "save:3000"]
                  : [
                      "save:4321",
                      "stop",
                      "start:4321",
                      "save:3000",
                      "start:3000",
                    ],
      );
      expect(latestSnackbarMessage()).toBe(
        scenario === "clear"
          ? "Error: bind failure"
          : scenario === "restored" ||
              scenario === "initial-save-failure" ||
              scenario === "auto-port" ||
              scenario === "stop-failure"
            ? "Could not change the receiver port. Previous settings were restored."
            : "Could not restore the receiver or its saved port. Check its settings and try again.",
      );
      if (scenario === "restored") {
        expect(
          document.querySelector<HTMLInputElement>('input[placeholder="Auto"]')
            ?.value,
        ).toBe("4321");
      }
    } finally {
      clear.mockRestore();
      save.mockRestore();
      stop.mockReset();
      start.mockReset();
      act(() => root.unmount());
      container.remove();
      setAppState(structuredClone(INITIAL_APP_STATE), true);
    }
  },
);
