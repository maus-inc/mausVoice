// @vitest-environment jsdom
import Dialog from "@mui/material/Dialog";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import {
  act,
  forwardRef,
  useImperativeHandle,
  useState,
  type ReactElement,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { OpenRouterModelPicker } from "./OpenRouterModelPicker";

const mocks = vi.hoisted(() => ({
  loadOpenRouterModels: vi.fn(),
  setOpenRouterSearchQuery: vi.fn(),
  toggleOpenRouterFavoriteModel: vi.fn(),
  delayVirtuosoScroll: false,
  completeVirtuosoScroll: null as null | (() => void),
}));

vi.mock("../../actions/openrouter.actions", () => ({
  getOpenRouterConfigForKey: () => undefined,
  loadOpenRouterModels: mocks.loadOpenRouterModels,
  setOpenRouterSearchQuery: mocks.setOpenRouterSearchQuery,
  toggleOpenRouterFavoriteModel: mocks.toggleOpenRouterFavoriteModel,
}));

vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});

vi.mock("react-virtuoso", () => {
  type Item = { type: string; label?: string; model?: { id: string } };
  type MockHandle = {
    scrollIntoView: (location: { index: number; done?: () => void }) => void;
  };
  type MockProps = {
    data: Item[];
    itemContent: (index: number, item: unknown) => ReactElement;
  };
  const Virtuoso = forwardRef<MockHandle, MockProps>(
    ({ data, itemContent }, ref) => {
      const [start, setStart] = useState(0);
      const windowSize = data.length > 10 ? 5 : data.length;
      useImperativeHandle(
        ref,
        () => ({
          scrollIntoView: ({ index, done }) => {
            setStart(index);
            if (mocks.delayVirtuosoScroll) {
              mocks.completeVirtuosoScroll = done ?? null;
            } else {
              done?.();
            }
          },
        }),
        [],
      );
      const first = data.length > 10 ? start : 0;
      const last = Math.min(first + windowSize, data.length);
      return (
        <div data-testid="virtuoso-mock" data-start-index={first}>
          {data.slice(first, last).map((item, offset) => {
            const index = first + offset;
            return (
              <div key={item.model?.id ?? `${item.type}-${item.label ?? ""}`}>
                {itemContent(index, item)}
              </div>
            );
          })}
        </div>
      );
    },
  );
  return { Virtuoso };
});

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const theme = createTheme();

describe("OpenRouterModelPicker loading, error, and interaction semantics", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = async (ui: ReactElement) => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en">
          <ThemeProvider theme={theme}>{ui}</ThemeProvider>
        </IntlProvider>,
      );
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.delayVirtuosoScroll = false;
    mocks.completeVirtuosoScroll = null;
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders a native collapsed trigger and a 320px loading skeleton", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "loading";
    setAppState(state, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={vi.fn()}
      />,
    );

    const trigger = container.querySelector(
      'button[aria-expanded="false"]',
    ) as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.type).toBe("button");
    expect(trigger?.querySelector("div, p, button")).toBeNull();
    const controlledRegionId = trigger?.getAttribute("aria-controls");
    const controlledRegion = container.querySelector<HTMLElement>(
      `[id="${controlledRegionId}"]`,
    );
    expect(controlledRegion?.getAttribute("role")).toBe("region");
    expect(controlledRegion?.hidden).toBe(true);

    await act(async () => {
      trigger?.click();
    });

    expect(container.querySelector('button[aria-expanded="true"]')).toBe(
      trigger,
    );
    expect(trigger?.getAttribute("aria-controls")).toBe(controlledRegionId);
    expect(controlledRegion?.hidden).toBe(false);
    expect(controlledRegion?.getAttribute("aria-labelledby")).toBe(trigger?.id);
    expect(
      container.querySelector('[data-testid="openrouter-models-skeleton"]'),
    ).not.toBeNull();
  });

  it("closes on Escape from search and returns focus to its trigger", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = [];
    setAppState(state, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={vi.fn()}
      />,
    );

    const trigger = container.querySelector(
      'button[aria-expanded="false"]',
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });
    const search = container.querySelector<HTMLInputElement>("input");
    expect(search).not.toBeNull();
    expect(search?.getAttribute("aria-label")).toBe("Search models...");
    expect(search?.placeholder).toBe("Search");
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "No models found",
    );
    expect(document.activeElement).toBe(search);

    await act(async () => {
      search!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    const collapsedTrigger = container.querySelector(
      'button[aria-expanded="false"]',
    );
    expect(collapsedTrigger).not.toBeNull();
    expect(document.activeElement).toBe(collapsedTrigger);
  });

  it("Escape from a model row closes only the picker and restores trigger focus", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = [
      {
        id: "openai/gpt-4o",
        name: "GPT-4o",
        context_length: 128000,
        pricing: { prompt: "0", completion: "0" },
      },
    ];
    setAppState(state, true);
    const onSelect = vi.fn();
    const onDialogClose = vi.fn();

    await render(
      <Dialog open onClose={onDialogClose}>
        <OpenRouterModelPicker
          apiKeyId="key-1"
          selectedModel={null}
          onModelSelect={onSelect}
        />
      </Dialog>,
    );

    const trigger = document.body.querySelector(
      'button[aria-expanded="false"]',
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });
    const categoryHeading = document.body.querySelector("h3");
    expect(categoryHeading?.textContent).toContain("All Models");
    const modelButton = document.body.querySelector<HTMLElement>(
      "button[aria-pressed]",
    );
    expect(modelButton).not.toBeNull();
    await act(async () => {
      modelButton!.focus();
    });

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      modelButton!.dispatchEvent(escape);
    });

    expect(escape.defaultPrevented).toBe(true);
    expect(onDialogClose).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    const collapsedTrigger = document.body.querySelector(
      'button[aria-expanded="false"]',
    );
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(collapsedTrigger);
  });

  it("names each favorite action with its model identity and current action", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = [
      {
        id: "openai/gpt-oss-20b",
        name: "OpenAI GPT OSS 20B",
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
      },
      {
        id: "fixture/other-model",
        name: "Another provider model",
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
      },
    ];
    setAppState(state, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={vi.fn()}
      />,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
        .click();
    });

    const otherModelButton = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    ].find((button) => button.textContent?.includes("Another provider model"));
    expect(otherModelButton).toBeDefined();
    await act(async () => otherModelButton!.focus());

    const favoriteNames = [
      ...container.querySelectorAll<HTMLButtonElement>(
        'button[aria-label*="favorites:"]',
      ),
    ].map((button) => button.getAttribute("aria-label"));
    expect(favoriteNames).toContain(
      "Remove from favorites: OpenAI GPT OSS 20B (openai/gpt-oss-20b)",
    );
    expect(favoriteNames).toContain(
      "Add to favorites: Another provider model (fixture/other-model)",
    );
  });

  it("disables row selection and favorite changes if the parent becomes disabled while expanded", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = [
      {
        id: "example/provider-model",
        name: "Provider model",
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
      },
    ];
    setAppState(state, true);
    const onSelect = vi.fn();

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={onSelect}
      />,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
        .click();
    });
    const modelButton = container.querySelector<HTMLElement>(
      "button[aria-pressed]",
    );
    expect(modelButton).not.toBeNull();
    await act(async () => modelButton!.focus());
    const favoriteButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Add to favorites:"]',
    );
    expect(favoriteButton?.getAttribute("aria-label")).toBe(
      "Add to favorites: Provider model (example/provider-model)",
    );

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={onSelect}
        disabled
      />,
    );
    const disabledModelButton = container.querySelector<HTMLElement>(
      "button[aria-pressed]",
    );
    const disabledFavoriteButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Add to favorites:"]',
    );
    expect((disabledModelButton as HTMLButtonElement | null)?.disabled).toBe(
      true,
    );
    expect(disabledFavoriteButton?.disabled).toBe(true);

    await act(async () => {
      disabledModelButton!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      disabledModelButton!.click();
      disabledFavoriteButton!.click();
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(mocks.toggleOpenRouterFavoriteModel).not.toHaveBeenCalled();

    const errorState = structuredClone(state);
    errorState.settings.openRouterModelsStatus = "error";
    act(() => setAppState(errorState, true));
    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={onSelect}
        disabled
      />,
    );
    const retryButton = container.querySelector<HTMLButtonElement>(
      '[role="alert"] button',
    );
    expect(retryButton?.disabled).toBe(true);
    await act(async () => retryButton?.click());
    expect(mocks.loadOpenRouterModels).not.toHaveBeenCalled();
  });

  it("keeps Tab traversal inside the catalog when the next row is recycled", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = Array.from(
      { length: 20 },
      (_, index) => ({
        id: `fixture/provider-model-${index}`,
        name: `Provider model ${index}`,
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
      }),
    );
    setAppState(state, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={vi.fn()}
      />,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
        .click();
    });

    const virtuoso = container.querySelector<HTMLElement>(
      '[data-testid="virtuoso-mock"]',
    )!;
    expect(virtuoso.getAttribute("data-start-index")).toBe("0");
    const visibleModels = virtuoso.querySelectorAll<HTMLButtonElement>(
      "button[aria-pressed]",
    );
    expect(visibleModels).toHaveLength(4);
    const lastVisibleModel = visibleModels[visibleModels.length - 1]!;
    await act(async () => lastVisibleModel.focus());
    const tabStops = virtuoso.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    );
    const lastVisibleTabStop = tabStops[tabStops.length - 1]!;
    expect(lastVisibleTabStop.getAttribute("aria-label")).toBe(
      "Add to favorites: Provider model 3 (fixture/provider-model-3)",
    );

    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => lastVisibleTabStop.dispatchEvent(tab));

    expect(tab.defaultPrevented).toBe(true);
    expect(virtuoso.getAttribute("data-start-index")).toBe("5");
    expect(document.activeElement?.textContent).toContain("Provider model 4");

    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      document.activeElement?.dispatchEvent(shiftTab);
    });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(virtuoso.getAttribute("data-start-index")).toBe("4");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Add to favorites: Provider model 3 (fixture/provider-model-3)",
    );
    expect(
      document.activeElement?.closest<HTMLElement>(
        "[data-openrouter-model-index]",
      )?.dataset.openrouterModelIndex,
    ).toBe("4");
  });

  it("ignores a delayed virtual scroll completion after the picker collapses", async () => {
    mocks.delayVirtuosoScroll = true;
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.openRouterModelsStatus = "success";
    state.settings.openRouterModels = Array.from(
      { length: 20 },
      (_, index) => ({
        id: `fixture/provider-model-${index}`,
        name: `Provider model ${index}`,
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
      }),
    );
    setAppState(state, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel={null}
        onModelSelect={vi.fn()}
      />,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
        .click();
    });

    const virtuoso = container.querySelector<HTMLElement>(
      '[data-testid="virtuoso-mock"]',
    )!;
    const modelButtons = virtuoso.querySelectorAll<HTMLButtonElement>(
      "button[aria-pressed]",
    );
    await act(async () => modelButtons[modelButtons.length - 1]!.focus());
    const tabStops = virtuoso.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    );
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => tabStops[tabStops.length - 1]!.dispatchEvent(tab));

    expect(tab.defaultPrevented).toBe(true);
    expect(mocks.completeVirtuosoScroll).toBeTypeOf("function");
    expect(
      (document.activeElement as HTMLElement).getAttribute("aria-pressed"),
    ).toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
        .click();
    });
    const restoredTrigger = container.querySelector(
      'button[aria-expanded="false"]',
    );
    expect(document.activeElement).toBe(restoredTrigger);

    await act(async () => mocks.completeVirtuosoScroll?.());
    expect(document.activeElement).toBe(restoredTrigger);
  });

  it("renders retryable loading error and selects a model through its native button", async () => {
    const onSelect = vi.fn();
    const errorState = structuredClone(INITIAL_APP_STATE);
    errorState.settings.openRouterModelsStatus = "error";
    setAppState(errorState, true);

    await render(
      <OpenRouterModelPicker
        apiKeyId="key-1"
        selectedModel="openai/gpt-4o"
        onModelSelect={onSelect}
      />,
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    )!;
    await act(async () => {
      trigger.click();
    });

    expect(container.querySelector('button[aria-expanded="true"]')).toBe(
      trigger,
    );
    const alert = container.querySelector(
      '[data-testid="openrouter-models-error"]',
    );
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute("role")).toBe("alert");

    const retryBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Try again"),
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn?.click();
    });
    expect(mocks.loadOpenRouterModels).toHaveBeenCalledTimes(1);

    act(() => {
      const successState = structuredClone(INITIAL_APP_STATE);
      successState.settings.openRouterModelsStatus = "success";
      successState.settings.openRouterModels = [
        {
          id: "openai/gpt-4o",
          name: "GPT-4o",
          context_length: 128000,
          pricing: { prompt: "0", completion: "0" },
        },
        {
          id: "anthropic/claude-3.5-sonnet",
          name: "Claude 3.5 Sonnet",
          context_length: 200000,
          pricing: { prompt: "0", completion: "0" },
        },
      ];
      setAppState(successState, true);
    });

    const options = container.querySelectorAll("button[aria-pressed]");
    expect(options.length).toBe(2);
    expect(options[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(options[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(options[0]?.querySelector("button")).toBeNull();

    const modelButton = options[1] as HTMLButtonElement;
    expect(modelButton.tagName).toBe("BUTTON");
    expect(modelButton.type).toBe("button");
    await act(async () => {
      modelButton.click();
    });
    expect(onSelect).toHaveBeenCalledWith("anthropic/claude-3.5-sonnet");
    expect(container.querySelector('button[aria-expanded="false"]')).toBe(
      trigger,
    );
    expect(document.activeElement).toBe(trigger);
  });
});
