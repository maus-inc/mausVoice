// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";

const mocks = vi.hoisted(() => ({
  available: vi.fn(async () => true),
  models: vi.fn<(_signal?: AbortSignal) => Promise<string[]>>(),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../repos/ollama.repo", () => ({
  OllamaRepo: class {
    checkAvailability = mocks.available;
    getAvailableModels = mocks.models;
  },
}));
import { OllamaModelPicker } from "./OllamaModelPicker";
ensureUiHarness();

it("keeps checking until the available server returns its models", async () => {
  let resolveModels: ((models: string[]) => void) | undefined;
  mocks.available.mockResolvedValue(true);
  mocks.models.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveModels = resolve;
      }),
  );
  const container = document.createElement("div");
  const onModelSelect = vi.fn();
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <OllamaModelPicker
            baseUrl="http://127.0.0.1:11434"
            selectedModel={null}
            onModelSelect={onModelSelect}
          />
        </IntlProvider>,
      );
      await Promise.resolve();
    });
    expect(mocks.models).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Checking Ollama connection",
    );
    expect(container.querySelector('[role="combobox"]')).toBeNull();
    const longModelId =
      "provider/long-context-model-name-with-a-distinctive-version-suffix";
    await act(async () => {
      resolveModels?.(["sample-model", longModelId]);
      await Promise.resolve();
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
    const input =
      container.querySelector<HTMLInputElement>('[role="combobox"]');
    expect(input?.disabled).toBe(false);
    expect(
      [...container.querySelectorAll<HTMLLabelElement>("label")].some(
        (label) => label.htmlFor === input?.id && label.textContent === "Model",
      ),
    ).toBe(true);
    await act(async () => {
      input!.focus();
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
    const listboxLabelId = listbox?.getAttribute("aria-labelledby");
    expect(document.getElementById(listboxLabelId ?? "")?.textContent).toBe(
      "Model",
    );
    expect(document.querySelector('[role="option"]')?.textContent).toContain(
      "sample-model",
    );
    expect(
      [...document.querySelectorAll('[role="option"]')].some(
        (option) => option.textContent === longModelId,
      ),
    ).toBe(true);
    const activeOptionId = input?.getAttribute("aria-activedescendant");
    expect(activeOptionId).toBeTruthy();
    expect(document.getElementById(activeOptionId!)?.textContent).toContain(
      "sample-model",
    );
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onModelSelect).toHaveBeenCalledWith("sample-model");
    expect(input?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(input?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(input?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(input);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("aborts a stalled listing, shows the connection error, and retries", async () => {
  vi.useFakeTimers();
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  let resolveLate: ((models: string[]) => void) | undefined;
  mocks.available.mockResolvedValue(true);
  mocks.models
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    )
    .mockResolvedValueOnce(["new-model"]);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <OllamaModelPicker
            baseUrl="http://127.0.0.1:11434"
            selectedModel={null}
            onModelSelect={vi.fn()}
          />
        </IntlProvider>,
      );
      await Promise.resolve();
    });
    const signal = mocks.models.mock.calls[0][0]!;
    expect(signal.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(signal.aborted).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Unable to connect to Ollama",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(mocks.models).toHaveBeenCalledTimes(2);
    expect(
      container.querySelector<HTMLInputElement>('[role="combobox"]')?.disabled,
    ).toBe(false);
    await act(async () => {
      resolveLate?.(["stale-model"]);
      await Promise.resolve();
    });
    const input =
      container.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(input.disabled).toBe(false);
    act(() => {
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent,
    );
    expect(options).toContain("new-model");
    expect(options).not.toContain("stale-model");
  } finally {
    act(() => root.unmount());
    container.remove();
    consoleError.mockRestore();
    vi.clearAllMocks();
    vi.useRealTimers();
  }
});
