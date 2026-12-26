// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import * as openrouterActions from "../../actions/openrouter.actions";
import { ThemeProvider } from "@mui/material";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { THEME_PROVIDER_CONFIG, theme } from "../../theme";
import { OpenRouterProviderRouting } from "./OpenRouterProviderRouting";

ensureUiHarness();

/**
 * The routing header's chevron is the one glyph in the settings surface whose
 * colour is a state rather than a constant, so it is asserted on the element
 * that renders it. The rule lives in the provider's own `sx`, which Emotion
 * only emits once the component mounts, so a stylesheet read from a row cannot
 * see it and this mounts the component itself.
 */
const ruleFor = (className: string, suffix = ""): string => {
  const css = Array.from(document.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .join("");
  const needle = `.${className}${suffix}`;
  const start = css.indexOf(needle + "{");
  if (start < 0) throw new Error(`no rule for ${needle}`);
  return css.slice(start, css.indexOf("}", start) + 1);
};

describe("routing chevron", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("rests muted and lifts to the primary tone on hover", () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            ThemeProvider,
            { theme, ...THEME_PROVIDER_CONFIG },
            createElement(OpenRouterProviderRouting, {
              apiKeyId: "preview-key",
            }) as never,
          ),
        ),
      );
    });

    const header = container.querySelector(".expand-icon")?.parentElement;
    const generated = Array.from(header?.classList ?? []).find((name) =>
      name.startsWith("css-"),
    );
    expect(generated).toBeTruthy();

    // The resting colour the header sets for the glyph, and the hover colour
    // that replaces it. Asserting only the hover rule would pass on a header
    // where the glyph inherits the title's tone and nothing visibly changes,
    // and asserting both colours somewhere in the sheet would pass on a header
    // whose two states are swapped. So each colour is read from its own
    // declaration: the resting rule carries no `:hover`, the hover rule does.
    const css = Array.from(document.querySelectorAll("style"))
      .map((style) => style.textContent ?? "")
      .join("");

    const declarations = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
      ([, selector, body]) => {
        const match = /(?:^|;)\s*color:\s*([^;]+)/.exec(body);
        return match && selector.includes(".expand-icon")
          ? [{ selector: selector.trim(), color: match[1].trim() }]
          : [];
      },
    );

    const resting = declarations.filter(
      (rule) => !rule.selector.includes(":hover"),
    );
    const hover = declarations.filter((rule) =>
      rule.selector.includes(":hover"),
    );

    expect(resting.map((rule) => rule.color)).toContain(
      "var(--app-palette-text-secondary)",
    );
    expect(hover.map((rule) => rule.color)).toContain(
      "var(--app-palette-text-primary)",
    );
    // The other direction too, so swapped states fail rather than pass.
    expect(resting.map((rule) => rule.color)).not.toContain(
      "var(--app-palette-text-primary)",
    );
    expect(hover.map((rule) => rule.color)).not.toContain(
      "var(--app-palette-text-secondary)",
    );
    expect(ruleFor(String(generated)).length).toBeGreaterThan(0);
  });

  it("does not start a second routing write while the first is pending", async () => {
    let finish!: () => void;
    const save = vi
      .spyOn(openrouterActions, "updateOpenRouterProviderRouting")
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
    try {
      produceAppState((draft) => {
        draft.settings.openRouterProvidersStatus = "success";
      });
      act(() =>
        root.render(
          <IntlProvider locale="en" messages={en}>
            <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
              <OpenRouterProviderRouting apiKeyId="one" />
            </ThemeProvider>
          </IntlProvider>,
        ),
      );
      act(() =>
        container
          .querySelector<HTMLButtonElement>("button[aria-expanded]")!
          .click(),
      );
      const checkbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
      const deny = container.querySelector<HTMLInputElement>(
        'input[type="radio"][value="deny"]',
      )!;
      act(() => {
        checkbox.focus();
        checkbox.click();
        deny.click();
      });
      expect(save).toHaveBeenCalledTimes(1);
      expect(
        checkbox.closest('[aria-busy="true"]')?.getAttribute("aria-disabled"),
      ).toBe("true");
      expect(document.activeElement).toBe(checkbox);
      act(() => deny.click());
      expect(save).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish();
        await Promise.resolve();
      });
      act(() => deny.click());
      expect(save).toHaveBeenCalledTimes(2);
      await act(async () => {
        finish();
        await Promise.resolve();
      });
    } finally {
      save.mockRestore();
    }
  });

  it("releases the busy guard after a rejected write so the user can retry", async () => {
    const save = vi
      .spyOn(openrouterActions, "updateOpenRouterProviderRouting")
      .mockRejectedValueOnce(new Error("synthetic failure"))
      .mockResolvedValueOnce();
    try {
      produceAppState((draft) => {
        draft.settings.openRouterProvidersStatus = "success";
      });
      act(() =>
        root.render(
          <IntlProvider locale="en" messages={en}>
            <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
              <OpenRouterProviderRouting apiKeyId="one" />
            </ThemeProvider>
          </IntlProvider>,
        ),
      );
      act(() =>
        container
          .querySelector<HTMLButtonElement>("button[aria-expanded]")!
          .click(),
      );
      const checkbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
      await act(async () => {
        checkbox.click();
        await Promise.resolve();
      });
      expect(checkbox.closest('[aria-busy="true"]')).toBeNull();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Couldn't save routing. Please try again.",
      );
      await act(async () => {
        checkbox.click();
        await Promise.resolve();
      });
      expect(save).toHaveBeenCalledTimes(2);
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      save.mockRestore();
    }
  });

  it("gives each expanded provider picker its own visible label", () => {
    produceAppState((draft) => {
      draft.settings.openRouterProvidersStatus = "success";
      draft.settings.openRouterProviders = [
        { slug: "first", name: "First provider" },
        { slug: "second", name: "Second provider" },
      ];
    });
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
            <OpenRouterProviderRouting apiKeyId="one" />
            <OpenRouterProviderRouting apiKeyId="two" />
          </ThemeProvider>
        </IntlProvider>,
      );
    });
    const headers = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ];
    expect(headers).toHaveLength(2);
    act(() => headers.forEach((header) => header.click()));
    const pickers = [
      ...container.querySelectorAll<HTMLElement>('[role="combobox"]'),
    ];
    expect(pickers).toHaveLength(2);
    const labels = pickers.map(
      (picker) => picker.getAttribute("aria-labelledby")!.split(" ")[0],
    );
    expect(new Set(labels).size).toBe(2);
    for (const id of labels)
      expect(document.getElementById(id)?.textContent).toBe("Add provider");
  });

  it("exposes a semantic toggle button and renders loading skeleton and error retry for providers", () => {
    produceAppState((draft) => {
      draft.settings.openRouterProvidersStatus = "loading";
    });

    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            ThemeProvider,
            { theme, ...THEME_PROVIDER_CONFIG },
            createElement(OpenRouterProviderRouting, {
              apiKeyId: "preview-key",
            }) as never,
          ),
        ),
      );
    });

    const toggle = container.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      toggle?.click();
    });

    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('[data-testid="openrouter-providers-skeleton"]'),
    ).not.toBeNull();

    act(() => {
      produceAppState((draft) => {
        draft.settings.openRouterProvidersStatus = "error";
      });
    });

    expect(
      container.querySelector('[data-testid="openrouter-providers-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Couldn't load providers.");
    expect(container.textContent).toContain("Try again");
  });
});
