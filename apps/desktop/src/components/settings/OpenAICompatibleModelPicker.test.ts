// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import en from "../../i18n/locales/en.json";
import de from "../../i18n/locales/de.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const {
  checkAvailabilityMock,
  getAvailableModelsMock,
  openAICompatibleRepoCalls,
  openAICompatibleRepoFetches,
  savedEndpointFetchArgs,
  privateFetch,
} = vi.hoisted(() => {
  return {
    checkAvailabilityMock: vi.fn(() => Promise.resolve(true)),
    getAvailableModelsMock: vi.fn((_signal?: AbortSignal) =>
      Promise.resolve(["model-a", "model-b"]),
    ),
    openAICompatibleRepoCalls: [] as string[],
    openAICompatibleRepoFetches: [] as unknown[],
    savedEndpointFetchArgs: [] as string[],
    privateFetch: vi.fn(),
  };
});

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../repos/ollama.repo", () => ({
  OpenAICompatibleRepo: class {
    constructor(baseUrl: string, _apiKey?: string, customFetch?: typeof fetch) {
      openAICompatibleRepoCalls.push(baseUrl);
      openAICompatibleRepoFetches.push(customFetch);
    }
    checkAvailability = checkAvailabilityMock;
    getAvailableModels = getAvailableModelsMock;
  },
}));

vi.mock("../../utils/secure-fetch.utils", () => ({
  createOpenAICompatibleFetch: vi.fn((apiKeyId: string) => {
    savedEndpointFetchArgs.push(apiKeyId);
    return vi.fn();
  }),
  secureFetch: privateFetch,
}));

import {
  OpenAICompatibleModelPicker,
  PROBE_TIMEOUT_MS,
} from "./OpenAICompatibleModelPicker";

ensureUiHarness();

let container: HTMLDivElement;
let root: Root;

const renderPicker = (
  baseUrl: string | null,
  locale: "en" | "de" = "en",
  onModelSelect = vi.fn(),
  disabled = false,
) => {
  act(() => {
    root.render(
      createElement(
        IntlProvider,
        { locale, messages: locale === "de" ? de : en },
        createElement(OpenAICompatibleModelPicker, {
          apiKeyId: "key-1",
          baseUrl,
          apiKey: null,
          includeV1Path: true,
          selectedModel: null,
          onModelSelect,
          disabled,
        }),
      ),
    );
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  checkAvailabilityMock.mockResolvedValue(true);
  getAvailableModelsMock.mockResolvedValue(["model-a", "model-b"]);
  openAICompatibleRepoCalls.length = 0;
  openAICompatibleRepoFetches.length = 0;
  savedEndpointFetchArgs.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("OpenAICompatibleModelPicker polling", () => {
  it("localizes the available model input placeholder", async () => {
    renderPicker("http://127.0.0.1:8080", "de");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector("input")).not.toBeNull();
    expect(container.querySelector("input")?.getAttribute("placeholder")).toBe(
      de.select_or_type_a_model,
    );
  });

  it("forwards typed and selected models and respects disabled state", async () => {
    const onModelSelect = vi.fn();
    renderPicker("http://127.0.0.1:8080", "en", onModelSelect);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const input = container.querySelector("input");
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      input!.focus();
      setValue.call(input, "custom-model");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onModelSelect).toHaveBeenCalledWith("custom-model");
    await act(async () => {
      setValue.call(input, "");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(onModelSelect).toHaveBeenCalledWith(null);
    const option = Array.from(
      document.querySelectorAll('[role="option"]'),
    ).find((element) => element.textContent === "model-a") as
      HTMLElement | undefined;
    expect(option).toBeDefined();
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
    const listboxLabelId = listbox?.getAttribute("aria-labelledby");
    expect(document.getElementById(listboxLabelId ?? "")?.textContent).toBe(
      "Model",
    );
    expect(input?.getAttribute("aria-activedescendant")).toBeTruthy();
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onModelSelect).toHaveBeenCalledWith("model-b");
    renderPicker("http://127.0.0.1:8080", "en", onModelSelect, true);
    expect(container.querySelector("input")?.disabled).toBe(true);
  });

  it("keeps typed free-solo text on Enter despite an auto-highlighted option", async () => {
    const onModelSelect = vi.fn();
    renderPicker("http://127.0.0.1:8080", "en", onModelSelect);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const input = container.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      input!.focus();
      setValue.call(input, "model");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const activeOptionId = input?.getAttribute("aria-activedescendant");
    expect(activeOptionId).toBeTruthy();
    expect(document.getElementById(activeOptionId!)?.textContent).toBe(
      "model-a",
    );
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onModelSelect).toHaveBeenLastCalledWith("model");
    await act(async () => {
      input!.blur();
    });
    expect(input?.value).toBe("model");
    expect(onModelSelect).toHaveBeenLastCalledWith("model");
  });

  it("does not start a second probe while one is still in flight", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst: ((value: boolean) => void) | undefined;
      checkAvailabilityMock.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      );
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
      });

      // Polling windows pass while the first request is still open: exactly
      // one probe ever runs at a time.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
      });
      expect(checkAvailabilityMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveFirst?.(true);
        await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops polling once the endpoint is available", async () => {
    vi.useFakeTimers();
    try {
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });
      // First probe resolved available; the models fetch finishes inside.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const afterAvailable = checkAvailabilityMock.mock.calls.length;
      expect(afterAvailable).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(checkAvailabilityMock).toHaveBeenCalledTimes(afterAvailable);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps probing while the endpoint is unavailable", async () => {
    vi.useFakeTimers();
    try {
      checkAvailabilityMock.mockResolvedValue(false);
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });
      const afterFirst = checkAvailabilityMock.mock.calls.length;
      expect(afterFirst).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
      });
      expect(checkAvailabilityMock.mock.calls.length).toBeGreaterThanOrEqual(
        afterFirst + 2,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a slow response from an earlier URL after the config changes", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst: ((value: boolean) => void) | undefined;
      checkAvailabilityMock.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      );
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
      });

      // Config changes while the first request is still in flight.
      checkAvailabilityMock.mockResolvedValue(false);
      renderPicker("http://192.168.1.99:9000");
      await act(async () => {
        await Promise.resolve();
      });

      // The stale first request now resolves available=true; the picker must
      // show the fresh request's result (unavailable), not the stale one.
      await act(async () => {
        resolveFirst?.(true);
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });

      const text = document.body.textContent ?? "";
      // Fresh state is "unavailable" → manual-input fallback, and none of
      // the stale first request's models leak into the UI.
      expect(text).toContain("doesn't support model listing");
      expect(text).not.toContain("model-a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds the /v1 path before probing an ollama-style base URL", async () => {
    renderPicker("http://127.0.0.1:11434");
    await act(async () => {
      await Promise.resolve();
    });

    expect(openAICompatibleRepoCalls[0]).toBe("http://127.0.0.1:11434/v1");
  });
  it("abandons a probe that never settles and schedules the retry", async () => {
    // The retry is only scheduled after the current run settles, so a `/models`
    // request that never answered held the next probe for as long as the network
    // kept it open and the picker sat on its initial loading indicator.
    vi.useFakeTimers();
    try {
      checkAvailabilityMock.mockImplementation(
        () => new Promise<boolean>(() => undefined),
      );
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
      });
      expect(checkAvailabilityMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
      });
      // The stuck run is abandoned and the picker falls back to manual input
      // rather than showing "Checking..." forever.
      expect(document.body.textContent).toContain(
        "doesn't support model listing",
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(checkAvailabilityMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out a stalled model listing and ignores its late response", async () => {
    vi.useFakeTimers();
    try {
      let resolveListing: ((models: string[]) => void) | undefined;
      getAvailableModelsMock.mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveListing = resolve;
          }),
      );
      checkAvailabilityMock
        .mockResolvedValueOnce(true)
        .mockResolvedValue(false);
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const signal = getAvailableModelsMock.mock.calls[0]?.[0] as AbortSignal;
      expect(signal.aborted).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
      });
      expect(signal.aborted).toBe(true);
      expect(document.body.textContent).toContain(
        "doesn't support model listing",
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(checkAvailabilityMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        resolveListing?.(["stale-model"]);
        await Promise.resolve();
      });
      expect(document.body.textContent).toContain(
        "doesn't support model listing",
      );
      expect(document.body.textContent).not.toContain("stale-model");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores an abandoned probe that settles after its own deadline", async () => {
    // The deadline has to abandon the run, not just stop waiting on it: a
    // request that answers minutes later still resumes its continuation, and
    // that continuation is the only thing standing between its stale verdict
    // and the state the retry has already written.
    vi.useFakeTimers();
    try {
      let resolveAbandoned: ((value: boolean) => void) | undefined;
      checkAvailabilityMock.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveAbandoned = resolve;
          }),
      );
      // Every later probe reports the endpoint as unavailable.
      checkAvailabilityMock.mockResolvedValue(false);
      renderPicker("http://127.0.0.1:8080");
      await act(async () => {
        await Promise.resolve();
      });
      expect(checkAvailabilityMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(checkAvailabilityMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(document.body.textContent).toContain(
        "doesn't support model listing",
      );

      // The abandoned run finally answers "available", with a model list.
      await act(async () => {
        resolveAbandoned?.(true);
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });

      // The retry's verdict stands: no models are fetched, and the picker keeps
      // the fallback the newer run established.
      expect(getAvailableModelsMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain(
        "doesn't support model listing",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("probes a key with no saved base URL through the private fetch", async () => {
    // `createOpenAICompatibleFetch` authorizes against the base URL stored on
    // the API-key row and rejects the call outright when that column is null. A
    // key persisted before the column existed still has none, and
    // `buildOpenAICompatibleUrl` resolves those to the documented local default,
    // so probing it through the saved-endpoint fetch could only ever fail.
    renderPicker(null);
    await act(async () => {
      await Promise.resolve();
    });

    expect(openAICompatibleRepoCalls[0]).toBe("http://127.0.0.1:8080/v1");
    expect(savedEndpointFetchArgs).toHaveLength(0);
    expect(openAICompatibleRepoFetches[0]).toBe(privateFetch);
  });

  it("probes a key with a saved base URL through the saved-endpoint fetch", async () => {
    renderPicker("https://api.example.com");
    await act(async () => {
      await Promise.resolve();
    });

    expect(savedEndpointFetchArgs).toEqual(["key-1"]);
    expect(openAICompatibleRepoFetches[0]).not.toBe(privateFetch);
  });
});
