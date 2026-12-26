// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ApiKey, PostProcessingMode } from "@maus-inc/types";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { produceAppState, setAppState } from "../../../store";
import { theme } from "../../../theme";
import { createDefaultPreferences } from "../../../actions/user-actions-core";
import { setUserPreferences } from "../../../utils/user.utils";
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

const renderCard = () =>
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

const renderWithMode = (mode: PostProcessingMode) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiPostProcessing.mode = mode;
  setAppState(state, true);
  renderCard();
};

const row = (title: string) =>
  Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(title),
  );

const rowText = (title: string) => row(title)?.textContent ?? "";

const groqKey: ApiKey = {
  id: "key-1",
  name: "Personal Groq",
  provider: "groq",
  keyFull: "placeholder-key-value",
  credentialStatus: "usable",
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("YourModelsCard post processing row", () => {
  it("reports the local engine instead of an API provider in Local mode", () => {
    renderWithMode("local");
    expect(container.textContent).toContain("Local engine");
    expect(container.textContent).toContain("On this computer");
  });

  // The reported state: Local was chosen while a usable provider stayed
  // selected. Opening Settings fresh must read the mode, not the selection.
  it("ignores the provider left selected when the card mounts in Local mode", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiPostProcessing.mode = "local";
    state.settings.aiPostProcessing.selectedApiKeyId = groqKey.id;
    state.apiKeyById = { [groqKey.id]: groqKey };
    setAppState(state, true);
    renderCard();

    expect(rowText("AI post processing")).toContain("Local engine");
    expect(rowText("AI post processing")).toContain("On this computer");
    expect(rowText("AI post processing")).not.toContain("Groq");
  });

  it("reports the off state when post processing is off", () => {
    renderWithMode("none");
    expect(container.textContent).not.toContain("Local engine");
    expect(container.textContent).toContain("Off");
  });

  // The reported regression: switching to Local left the previously selected
  // API provider on the card until a manual refresh. The card must follow the
  // store slice in the same mounted instance, with no remount.
  it("updates immediately when the mode switches from API to Local", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiPostProcessing.mode = "api";
    state.settings.aiPostProcessing.selectedApiKeyId = groqKey.id;
    state.apiKeyById = { [groqKey.id]: groqKey };
    setAppState(state, true);
    renderCard();
    expect(rowText("AI post processing")).toContain("Groq");

    const switchMode = (mode: PostProcessingMode) => {
      act(() => {
        produceAppState((draft) => {
          draft.settings.aiPostProcessing.mode = mode;
        });
      });
    };

    switchMode("local");
    expect(rowText("AI post processing")).toContain("Local engine");
    expect(rowText("AI post processing")).toContain("On this computer");
    expect(rowText("AI post processing")).not.toContain("Groq");

    switchMode("none");
    expect(rowText("AI post processing")).toContain("Off");
    expect(rowText("AI post processing")).not.toContain("Local engine");

    switchMode("api");
    expect(rowText("AI post processing")).toContain("Groq");
    expect(rowText("AI post processing")).not.toContain("Local engine");
  });

  it("reflects the persisted mode after a restart", () => {
    // Hydration is the restart path: the settings slice starts empty and the
    // stored preferences fill it in. Local must survive that round trip, or the
    // card reports the provider the last session left behind.
    const state = structuredClone(INITIAL_APP_STATE);
    state.apiKeyById = { [groqKey.id]: groqKey };
    setAppState(state, true);
    renderCard();

    expect(rowText("AI post processing")).toContain("Off");

    act(() => {
      produceAppState((draft) => {
        setUserPreferences(draft, {
          ...createDefaultPreferences(),
          postProcessingMode: "local",
          postProcessingApiKeyId: groqKey.id,
        });
      });
    });

    expect(rowText("AI post processing")).toContain("Local engine");
    expect(rowText("AI post processing")).toContain("On this computer");
    expect(rowText("AI post processing")).not.toContain("Groq");
  });
});

describe("YourModelsCard transcription row", () => {
  it("reports the on-device engine when transcription runs locally", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "local";
    state.settings.aiTranscription.selectedApiKeyId = groqKey.id;
    state.apiKeyById = { [groqKey.id]: groqKey };
    setAppState(state, true);
    renderCard();

    expect(rowText("AI transcription")).toContain("On this computer");
    expect(rowText("AI transcription")).not.toContain("Groq");
  });

  it("reports the provider when transcription dispatches to an API key", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = groqKey.id;
    state.apiKeyById = { [groqKey.id]: groqKey };
    setAppState(state, true);
    renderCard();

    expect(rowText("AI transcription")).toContain("Groq");
    expect(rowText("AI transcription")).toContain("Cloud");
  });
});
