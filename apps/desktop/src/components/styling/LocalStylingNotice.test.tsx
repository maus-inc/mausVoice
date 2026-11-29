// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import de from "../../i18n/locales/de.json";
import en from "../../i18n/locales/en.json";
import { theme } from "../../theme";
import { LocalStylingNotice } from "./LocalStylingNotice";

ensureUiHarness();

describe("LocalStylingNotice", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (locale = "en", messages: Record<string, string> = en) =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale, messages },
            createElement(LocalStylingNotice),
          ),
        ),
      );
    });

  const text = (): string => container.textContent ?? "";

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says the local styles still run and that custom styles need AI", () => {
    render();

    expect(text()).toContain("AI post-processing is off");
    expect(text()).toContain(
      "Built-in styles still run on this device, with no network call. Custom styles need AI.",
    );
  });

  it("stays two blocks, with no style names to keep in step", () => {
    // The list of eight names was the verbose part: it read as a quality
    // promise for the structured styles and it had to be translated and
    // ordered. The component now carries a heading and one sentence, so this
    // pins that shape rather than any tone data.
    render();

    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    expect(text()).not.toContain("Polished");
    expect(text()).not.toContain("Notes");
  });

  it("reads the sentence from the catalog rather than building it", () => {
    render("de", de);

    expect(text()).toContain(
      de["built_in_styles_still_run_on_this_device_with_no_network_cal"],
    );
  });
});
