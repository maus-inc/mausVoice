// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import de from "../../i18n/locales/de.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import {
  MicrophoneSelector,
  type MicrophoneSelectorProps,
} from "./MicrophoneSelector";

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@maus-inc/desktop-native-apis", () => ({
  commands: { listMicrophones: mocks.list },
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
ensureUiHarness();
type Devices = { label: string; isDefault: boolean; caution: boolean }[];
const device = (label: string): Devices => [
  { label, isDefault: false, caution: false },
];
const pending = () => {
  const control = {
    resolve: vi.fn<(value: Devices) => void>(),
    reject: vi.fn<(reason: unknown) => void>(),
  };
  const promise = new Promise<Devices>((resolve, reject) => {
    control.resolve.mockImplementation(resolve);
    control.reject.mockImplementation(reject);
  });
  return { ...control, promise };
};
let root: Root | undefined;
let container: HTMLDivElement;
let media: EventTarget;
let originalMedia: PropertyDescriptor | undefined;
let errors: ReturnType<typeof vi.spyOn>;
let originalScrollIntoView: PropertyDescriptor | undefined;
const render = async (
  props: Partial<MicrophoneSelectorProps> = {},
  locale = "en",
  messages = {},
) => {
  await act(async () =>
    root?.render(
      <IntlProvider
        locale={locale}
        messages={messages}
        onError={() => undefined}
      >
        <MicrophoneSelector value="new mic" onChange={vi.fn()} {...props} />
      </IntlProvider>,
    ),
  );
};
beforeEach(() => {
  originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  mocks.list.mockReset().mockResolvedValue(device("new mic"));
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  originalMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  media = new EventTarget();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: media,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
  if (originalMedia)
    Object.defineProperty(navigator, "mediaDevices", originalMedia);
  else Reflect.deleteProperty(navigator, "mediaDevices");
  vi.restoreAllMocks();
  if (originalScrollIntoView)
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      originalScrollIntoView,
    );
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("exposes only named microphone choices, not the visual divider", async () => {
  const longName = `Studio microphone ${"W".repeat(90)}`;
  await render({
    value: null,
    microphones: [{ value: "mic-1", label: longName }],
  });
  const select = container.querySelector<HTMLElement>('[role="combobox"]')!;
  act(() =>
    select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  const visibleOptions = [
    ...document.querySelectorAll<HTMLElement>(
      '[role="option"]:not([aria-hidden="true"])',
    ),
  ];
  expect(visibleOptions.map((option) => option.textContent)).toEqual([
    "AutomaticRecommended",
    longName,
  ]);
});

describe("microphone request ownership", () => {
  it("ignores an older success after a newer device-change load finishes", async () => {
    const first = pending();
    const second = pending();
    mocks.list
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render();
    await act(async () => media.dispatchEvent(new Event("devicechange")));
    expect(mocks.list).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve(device("new mic")));
    expect(container.textContent).not.toContain("Currently unavailable");
    await act(async () => first.resolve(device("old mic")));
    expect(container.textContent).not.toContain("Currently unavailable");
  });

  it("keeps the latest request loading when an obsolete request fails", async () => {
    const first = pending();
    const second = pending();
    mocks.list
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render();
    await act(async () => media.dispatchEvent(new Event("devicechange")));
    await act(async () =>
      first.reject(new Error("private old device details")),
    );
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    await act(async () => second.resolve(device("new mic")));
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("allows refresh after the newest device-change result even if an older refresh is still pending", async () => {
    const oldRefresh = pending();
    const latest = pending();
    const retry = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(oldRefresh.promise)
      .mockReturnValueOnce(latest.promise)
      .mockReturnValueOnce(retry.promise);
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => button.click());
    await act(async () => media.dispatchEvent(new Event("devicechange")));
    await act(async () => latest.resolve(device("new mic")));
    expect(button.getAttribute("aria-disabled")).toBeNull();
    act(() => button.click());
    expect(mocks.list).toHaveBeenCalledTimes(4);
    await act(async () => oldRefresh.resolve(device("old mic")));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.click());
    expect(mocks.list).toHaveBeenCalledTimes(4);
    await act(async () => retry.resolve(device("new mic")));
    expect(button.getAttribute("aria-disabled")).toBeNull();
  });

  it("does not overwrite supplied devices with a pending native result", async () => {
    const first = pending();
    mocks.list.mockReturnValueOnce(first.promise);
    await render();
    await render({
      microphones: [{ value: "new mic", label: "Provided microphone" }],
    });
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    await act(async () => first.resolve(device("old mic")));
    expect(container.textContent).toContain("Provided microphone");
    expect(container.textContent).not.toContain("Currently unavailable");
    await act(async () => media.dispatchEvent(new Event("devicechange")));
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(container.querySelector("button")?.disabled).toBe(true);
  });

  it("drops late failures after unmount without logging device details", async () => {
    const first = pending();
    mocks.list.mockReturnValueOnce(first.promise);
    await render();
    act(() => root?.unmount());
    root = undefined;
    await act(async () =>
      first.reject(new Error("private unmounted device details")),
    );
    expect(errors).not.toHaveBeenCalled();
    media.dispatchEvent(new Event("devicechange"));
    expect(mocks.list).toHaveBeenCalledOnce();
  });

  it("localizes failures at render time without reloading or echoing native errors", async () => {
    mocks.list.mockRejectedValueOnce(
      new Error("secret device and user directory"),
    );
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Unable to fetch microphones. Please try again.",
    );
    expect(JSON.stringify(errors.mock.calls)).not.toContain("secret device");
    await render({}, "de", de);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Mikrofone konnten nicht geladen werden",
    );
    expect(mocks.list).toHaveBeenCalledOnce();
  });

  it("localizes missing-device labels", async () => {
    await render({ microphones: [] }, "de", de);
    expect(container.textContent).toContain("new mic (nicht verfügbar)");
  });

  it("keeps the refresh action focused and rejects same-tick duplicates while loading", async () => {
    const refresh = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(refresh.promise);
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      button.focus();
      button.click();
      button.click();
    });
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    await act(async () => refresh.reject(new Error("unavailable")));
    expect(button.getAttribute("aria-disabled")).toBeNull();
    await act(async () => button.click());
    expect(mocks.list).toHaveBeenCalledTimes(3);
  });

  it("reveals a failed manual refresh only while focus remains on refresh", async () => {
    const refresh = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(refresh.promise);
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scroll,
    });
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      button.focus();
      button.click();
    });
    await act(async () => refresh.reject(new Error("unavailable")));
    expect(document.activeElement).toBe(button);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("does not reveal the alert by scrolling a focused action off a short viewport", async () => {
    const refresh = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(refresh.promise);
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scroll,
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const top =
          this.getAttribute("role") === "alert" ? window.innerHeight + 10 : 0;
        return {
          top,
          bottom: top + 20,
          left: 0,
          right: 20,
          width: 20,
          height: 20,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      },
    );
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      button.focus();
      button.click();
    });
    await act(async () => refresh.reject(new Error("unavailable")));
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });

  it("does not scroll a focused action out of a short scrollable ancestor", async () => {
    const refresh = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(refresh.promise);
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scroll,
    });
    container.style.overflowY = "auto";
    Object.defineProperties(container, {
      scrollHeight: { value: 500 },
      clientHeight: { value: 100 },
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const top = this.getAttribute("role") === "alert" ? 120 : 0;
        const height = this === container ? 100 : 20;
        return {
          top,
          bottom: top + height,
          left: 0,
          right: 20,
          width: 20,
          height,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      },
    );
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      button.focus();
      button.click();
    });
    await act(async () => refresh.reject(new Error("unavailable")));
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });

  it("does not scroll for a background failure or after focus moves away", async () => {
    const first = pending();
    const second = pending();
    mocks.list
      .mockResolvedValueOnce(device("new mic"))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scroll,
    });
    await render();
    const button = container.querySelector<HTMLButtonElement>("button")!;
    act(() => button.focus());
    await act(async () => media.dispatchEvent(new Event("devicechange")));
    await act(async () => first.reject(new Error("background")));
    expect(scroll).not.toHaveBeenCalled();
    act(() => button.click());
    act(() => button.blur());
    await act(async () => second.reject(new Error("manual")));
    expect(scroll).not.toHaveBeenCalled();
  });

  it("disables manual refresh along with the selector", async () => {
    await render({ disabled: true });
    expect(container.querySelector("button")?.disabled).toBe(true);
  });
});
