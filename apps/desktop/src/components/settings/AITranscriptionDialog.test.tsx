// @vitest-environment jsdom
import { ThemeProvider, createTheme } from "@mui/material";
import type { ApiKey } from "@maus-inc/types";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

// The provider panel pulls in repos, Tauri and the download lifecycle. It is
// the child this disclosure sits under, not what is under test here.
vi.mock("./AITranscriptionConfiguration", () => ({
  AITranscriptionConfiguration: () =>
    createElement("div", null, "provider-panel"),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { AITranscriptionDialog } from "./AITranscriptionDialog";
import en from "../../i18n/locales/en.json";

ensureUiHarness();

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const STREAMING_CLAIM = "as you speak";
// A batch session pretranscribes at natural pauses, so a completed chunk
// is already on the provider while the user keeps talking. The old copy
// ("only after you stop, so cancelling sends nothing") was false.
const BATCH_CLAIM = "as you pause";

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const openDialogWith = (provider?: ApiKey["provider"]) => {
  produceAppState((draft) => {
    draft.settings.aiTranscriptionDialogOpen = true;
    if (provider) {
      draft.apiKeyById = {
        "key-1": {
          id: "key-1",
          name: "key-1",
          provider,
          createdAt: "2026-01-01T00:00:00.000Z",
          keyFull: "sk-test",
        },
      };
      draft.settings.aiTranscription.mode = "api";
      draft.settings.aiTranscription.selectedApiKeyId = "key-1";
    } else {
      draft.settings.aiTranscription.mode = "local";
    }
  });
};

describe("AITranscriptionDialog audio transmission disclosure", () => {
  let container: HTMLDivElement;
  let root: Root;

  const renderDialog = async () => {
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            ThemeProvider,
            { theme: createTheme() },
            createElement(AITranscriptionDialog),
          ),
        ),
      );
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe(
      "AI transcription",
    );
  };

  beforeEach(() => {
    resetState();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetState();
  });

  it("names the selected provider by its bare display name", async () => {
    openDialogWith("assemblyai");
    await renderDialog();
    // The bare name, never the "API • AssemblyAI" session label.
    // The dialog renders through a portal, so the text lands on the document.
    const text = document.body.textContent ?? "";
    expect(text).toContain("Audio is sent to AssemblyAI as you speak");
    expect(text).not.toContain("API • AssemblyAI");
  });

  it("describes a batch provider as uploading only after the recording stops", async () => {
    // Groq dispatches to BatchTranscriptionSession, which uploads when
    // recording stops. The dialog used to promise live streaming here.
    openDialogWith("groq");
    await renderDialog();
    const text = document.body.textContent ?? "";
    expect(text).toContain(BATCH_CLAIM);
    expect(text).not.toContain(STREAMING_CLAIM);
  });

  it("says nothing about transmission in local mode", async () => {
    openDialogWith();
    await renderDialog();
    const text = document.body.textContent ?? "";
    expect(text).toContain("provider-panel");
    expect(text).not.toContain(STREAMING_CLAIM);
    expect(text).not.toContain(BATCH_CLAIM);
  });

  it("keeps the close control outside the element that names the dialog", async () => {
    openDialogWith();
    await renderDialog();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const labelled = document.getElementById(
      dialog.getAttribute("aria-labelledby")!,
    )!;
    // A control inside the labelling element folds its own accessible name into
    // the dialog's, which announced this dialog as "AI transcription Close".
    expect(labelled.textContent).toBe("AI transcription");
    expect(labelled.querySelector("button")).toBeNull();
    const closeControls = [...dialog.querySelectorAll("button")].filter(
      (node) =>
        (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() ===
        "Close",
    );
    expect(closeControls).toHaveLength(1);
  });
});
