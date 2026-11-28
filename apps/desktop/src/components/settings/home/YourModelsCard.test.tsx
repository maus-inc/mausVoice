// @vitest-environment jsdom
import type { ApiKey } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { setAppState } from "../../../store";
import { theme } from "../../../theme";
import { YourModelsCard } from "./YourModelsCard";

ensureUiHarness();

const makeKey = (id: string, provider: ApiKey["provider"]): ApiKey => ({
  id,
  name: `${provider} key`,
  provider,
  createdAt: "2026-11-28T00:00:00Z",
  keySuffix: "1234",
  keyFull: "sk-test-1234",
  credentialStatus: "usable",
});

/**
 * What the three summary rows lead with.
 *
 * The marks are the row's identity: the issue that produced this card asked for
 * icons that say what each job is (speech coming in, a transformation, a chat)
 * rather than generic automation symbols, and the page that owns these settings
 * wears the same three. These assertions hold the summary to that vocabulary and
 * to the provider-first rule behind it.
 */
describe("YourModelsCard", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              MemoryRouter,
              { initialEntries: ["/dashboard/settings/home"] },
              createElement(YourModelsCard),
            ),
          ),
        ),
      );
    });

  const row = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(title),
    );

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("leads each row with the glyph for the job it reports", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    setAppState(state, true);
    render();

    // Speech comes in for transcription, a wand transforms for post
    // processing, and the assistant is the chat the app already opens from its
    // menu.
    expect(container.querySelector("svg.lucide-speech")).not.toBeNull();
    expect(container.querySelector("svg.lucide-wand-sparkles")).not.toBeNull();
    expect(container.querySelector("svg.lucide-message-square")).not.toBeNull();
    // The equalizer and the mascot head are the generic stand-ins the card
    // used to wear; none of the three rows may fall back to them.
    expect(container.querySelector("svg.lucide-audio-lines")).toBeNull();
    expect(container.querySelector("svg.lucide-bot")).toBeNull();
  });

  it("leads with the provider's own mark once a row resolves to one", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiPostProcessing = {
      ...state.settings.aiPostProcessing,
      mode: "api",
      selectedApiKeyId: "key-openai",
    };
    state.apiKeyById["key-openai"] = makeKey("key-openai", "openai");
    setAppState(state, true);
    render();

    // The row names OpenAI, so the provider's mark leads it and the generic
    // wand would be a second, vaguer answer to the same question.
    const rowElement = row("OpenAI");
    expect(rowElement).toBeDefined();
    expect(rowElement?.querySelector("svg.lucide-wand-sparkles")).toBeNull();
    expect(rowElement?.querySelector("svg")).not.toBeNull();
    expect(container.querySelector("svg.lucide-speech")).not.toBeNull();
    expect(container.querySelector("svg.lucide-message-square")).not.toBeNull();
  });

  it("keeps a long model name whole on its wrapped lines", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    setAppState(state, true);
    render();

    // The local model name is the one title the app does not choose the length
    // of. It wraps rather than ellipsises, and the whole name has to survive
    // onto those lines.
    const modelRow = row("Whisper");
    expect(modelRow?.textContent).toMatch(/Whisper \w+ \(\d+ MB\)/);
  });
});
