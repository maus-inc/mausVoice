// @vitest-environment jsdom
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { act, type ReactElement } from "react";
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

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: Array<{ type: string; label?: string; model?: { id: string } }>;
    itemContent: (index: number, item: unknown) => ReactElement;
  }) => (
    <div data-testid="virtuoso-mock">
      {data.map((item, index) => (
        <div key={item.model?.id ?? `${item.type}-${item.label ?? ""}`}>
          {itemContent(index, item)}
        </div>
      ))}
    </div>
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const theme = createTheme();

describe("OpenRouterModelPicker loading, error, and keyboard semantics", () => {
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

  it("renders a keyboard-operable button trigger when collapsed and a 320px skeleton while loading", async () => {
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

    await act(async () => {
      trigger?.click();
    });

    expect(
      container.querySelector('[data-testid="openrouter-models-skeleton"]'),
    ).not.toBeNull();
  });

  it("renders a retryable alert when model loading fails and supports keyboard model selection when loaded", async () => {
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

    await act(async () => {
      (
        container.querySelector(
          'button[aria-expanded="false"]',
        ) as HTMLButtonElement
      ).click();
    });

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

    const options = container.querySelectorAll('[role="button"][aria-pressed]');
    expect(options.length).toBe(2);
    expect(options[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(options[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(options[0]?.querySelector("button")).toBeNull();

    await act(async () => {
      options[1]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onSelect).toHaveBeenCalledWith("anthropic/claude-3.5-sonnet");
  });
});
