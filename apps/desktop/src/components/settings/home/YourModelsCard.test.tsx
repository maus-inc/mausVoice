// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { setAppState } from "../../../store";
import { theme } from "../../../theme";
import { YourModelsCard } from "./YourModelsCard";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

ensureUiHarness();

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const renderWithMode = (mode: "api" | "local" | "none") => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiPostProcessing.mode = mode;
  setAppState(state, true);
  act(() =>
    root.render(
      createElement(
        ThemeProvider,
        { theme },
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(MemoryRouter, null, createElement(YourModelsCard)),
        ),
      ),
    ),
  );
};

describe("YourModelsCard post processing row", () => {
  it("reports the local engine instead of an API provider in Local mode", () => {
    renderWithMode("local");
    expect(container.textContent).toContain("Local engine");
    expect(container.textContent).toContain("On this computer");
  });

  it("reports the off state when post processing is off", () => {
    renderWithMode("none");
    expect(container.textContent).not.toContain("Local engine");
    expect(container.textContent).toContain("Off");
  });
});
