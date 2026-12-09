// @vitest-environment jsdom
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
    await act(async () => {
      rejectWrite?.(new Error("write failed"));
      await Promise.resolve();
    });
    expect(pair.getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(save);
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(inputs[0].disabled).toBe(false);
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
    act(() =>
      [...main.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Import invite")!
        .click(),
    );
    const dialog = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].at(-1)!;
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
    await act(async () => {
      rejectPairing?.(new Error("pairing failed"));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(button);
    expect(input.value).toBe("fixture-invite");
    expect(input.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBeNull();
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
    expect(getAppState().snackbarMessage).toBe(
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
    await act(async () => {
      fail(new Error("save failed"));
      await Promise.resolve();
    });
    expect(apply.disabled).toBe(false);
    savePort.mockResolvedValueOnce(undefined);
    await act(async () => {
      apply.click();
      await Promise.resolve();
    });
    expect(savePort).toHaveBeenCalledTimes(2);
  } finally {
    savePort.mockRestore();
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
