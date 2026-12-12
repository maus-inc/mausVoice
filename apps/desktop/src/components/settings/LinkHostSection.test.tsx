// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  handler: null as ((event: { payload: unknown }) => void) | null,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { LinkHostSection } from "./LinkHostSection";

ensureUiHarness();
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const status = {
  running: true,
  port: 47821,
  addresses: ["192.168.1.20"],
  fingerprintSha256: "ab".repeat(32),
  deviceId: "desktop-abc",
  deviceName: "Studio",
  pairingPin: null,
  pairingExpiresAt: null,
  connectedDevices: [],
  pairedDevices: [],
};

describe("LinkHostSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.handler = null;
    mocks.listen.mockImplementation(
      (_event: string, handler: (event: { payload: unknown }) => void) => {
        mocks.handler = handler;
        return Promise.resolve(() => undefined);
      },
    );
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "link_host_status") return Promise.resolve(status);
      if (command === "link_host_list_devices")
        return Promise.resolve([
          {
            deviceId: "phone-1",
            name: "Pixel test",
            platform: "android",
            credentialId: "cred-1",
            scopes: ["sync"],
            pairedAt: "2026-12-01T00:00:00Z",
            lastSeenAt: null,
            revokedAt: null,
          },
        ]);
      if (command === "link_host_start_pairing")
        return Promise.resolve("123456");
      if (command === "link_host_approve_pairing") return Promise.resolve(true);
      if (command === "link_host_rename_device") return Promise.resolve(true);
      if (command === "link_host_revoke_device") return Promise.resolve(true);
      return Promise.resolve(null);
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const render = async () => {
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(LinkHostSection),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  };

  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.includes(label),
    );
    expect(button, `button ${label}`).toBeTruthy();
    await act(async () => {
      button?.click();
    });
  };

  it("shows the address, starts a pairing window and shows the PIN", async () => {
    await render();
    expect(container.textContent).toContain("192.168.1.20:47821");
    await click("Pair a phone");
    expect(mocks.invoke).toHaveBeenCalledWith("link_host_start_pairing", {
      pin: null,
    });
    expect(container.textContent).toContain("123456");
  });

  it("approves a pending request from the event payload", async () => {
    await render();
    await act(async () => {
      mocks.handler?.({
        payload: {
          deviceId: "phone-1",
          deviceName: "Pixel test",
          platform: "android",
          scopes: ["dictation.deliver", "sync"],
          expiresAt: "2026-12-01T00:05:00Z",
        },
      });
    });
    expect(container.textContent).toContain("Pixel test");
    await click("Approve");
    expect(mocks.invoke).toHaveBeenCalledWith("link_host_approve_pairing", {
      deviceId: "phone-1",
      approved: true,
    });
  });

  it("renames a paired device", async () => {
    await render();
    await click("Rename");
    const input =
      container.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input).toBeTruthy();
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setValue?.call(input, "Desk phone");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save");
    expect(mocks.invoke).toHaveBeenCalledWith("link_host_rename_device", {
      deviceId: "phone-1",
      name: "Desk phone",
    });
  });

  it("lists a paired device and revokes it", async () => {
    await render();
    expect(container.textContent).toContain("Pixel test");
    await click("Revoke");
    expect(mocks.invoke).toHaveBeenCalledWith("link_host_revoke_device", {
      deviceId: "phone-1",
    });
  });
});
