// @vitest-environment jsdom
import { ThemeProvider, createTheme } from "@mui/material";
import type { ApiKey } from "@maus-inc/types";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  goToOnboardingPage: vi.fn(),
  loadApiKeys: vi.fn(async () => undefined),
  trackButtonClick: vi.fn(),
  refreshLocalTranscriptionDevices: vi.fn(async () => undefined),
  refreshLocalTranscriptionModelStatuses: vi.fn(async () => undefined),
  selectValidLocalTranscriptionFallbackModel: vi.fn(async () => undefined),
}));

vi.mock("../../actions/api-key.actions", () => ({
  loadApiKeys: mocks.loadApiKeys,
}));

vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: mocks.goToOnboardingPage,
}));

vi.mock("../../actions/settings-local-transcription.actions", () => ({
  cancelLocalTranscriptionModelDownload: vi.fn(async () => undefined),
  deleteLocalTranscriptionModel: vi.fn(async () => null),
  downloadLocalTranscriptionModel: vi.fn(async () => undefined),
  pauseLocalTranscriptionModelDownload: vi.fn(async () => undefined),
  refreshLocalTranscriptionDevices: mocks.refreshLocalTranscriptionDevices,
  refreshLocalTranscriptionModelStatuses:
    mocks.refreshLocalTranscriptionModelStatuses,
  resumeLocalTranscriptionModelDownload: vi.fn(async () => undefined),
  selectValidLocalTranscriptionFallbackModel:
    mocks.selectValidLocalTranscriptionFallbackModel,
}));

vi.mock("../../hooks/system-capabilities.hooks", () => ({
  useSystemCapabilities: () => ({
    capabilities: { ramGb: 16, cpuCores: 8, gpus: [] },
    loading: false,
  }),
}));

vi.mock("../../utils/analytics.utils", () => ({
  trackButtonClick: mocks.trackButtonClick,
}));

vi.mock("../settings/ApiKeyList", () => ({
  ApiKeyList: () => createElement("div", null, "provider-key-list"),
}));

vi.mock("./OnboardingCommon", async () => {
  const { createElement: create } = await import("react");
  return {
    BackButton: () => null,
    DualPaneLayout: ({ left }: { left?: ReactNode }) =>
      create("div", null, left),
    OnboardingContinueButton: ({
      onClick,
      label,
    }: {
      onClick: () => void;
      label?: ReactNode;
    }) => create("button", { onClick }, label ?? "Continue"),
    OnboardingFormHeader: ({ title }: { title?: ReactNode }) =>
      create("h1", null, title),
    OnboardingFormLayout: ({
      children,
      actions,
    }: {
      children?: ReactNode;
      actions?: ReactNode;
    }) => create("div", null, children, actions),
  };
});

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { ChooseTranscriptionForm } from "./ChooseTranscriptionForm";

ensureUiHarness();

const STREAMING_CLAIM = "as you speak";
const BATCH_CLAIM = "as you pause";

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const selectCloudProvider = (provider: ApiKey["provider"] = "assemblyai") => {
  produceAppState((draft) => {
    draft.apiKeyById = {
      "key-1": {
        id: "key-1",
        name: "key-1",
        provider,
        createdAt: "2026-01-01T00:00:00.000Z",
        keyFull: "sk-test",
        credentialStatus: "usable",
      },
    };
    draft.settings.aiTranscription.mode = "api";
    draft.settings.aiTranscription.selectedApiKeyId = "key-1";
  });
};

const selectLocalProvider = () => {
  produceAppState((draft) => {
    draft.settings.aiTranscription.mode = "local";
  });
};

describe("ChooseTranscriptionForm", () => {
  let container: HTMLDivElement;
  let root: Root;

  const renderForm = async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme({ cssVariables: true }) },
          createElement(ChooseTranscriptionForm),
        ),
      );
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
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

  it("discloses streaming for a provider that streams while you talk", async () => {
    selectCloudProvider("assemblyai");
    await renderForm();
    expect(container.textContent).toContain(STREAMING_CLAIM);
    expect(container.textContent).not.toContain(BATCH_CLAIM);
  });

  it("discloses the upload point for a provider that transcribes in batch", async () => {
    selectCloudProvider("groq");
    await renderForm();
    expect(container.textContent).toContain(BATCH_CLAIM);
    expect(container.textContent).not.toContain(STREAMING_CLAIM);
  });

  it("shows hardware recommendation and no-surprise-download notice in local mode", async () => {
    selectLocalProvider();
    await renderForm();
    expect(container.textContent).toContain("Recommended");
    expect(container.textContent).toContain("16 GB RAM · 8 cores · CPU");
    expect(container.textContent).toContain(
      "Nothing will download in the background",
    );
    expect(container.textContent).not.toContain(STREAMING_CLAIM);
    expect(container.textContent).not.toContain(BATCH_CLAIM);
  });

  it("claims nothing while no provider has been chosen", async () => {
    produceAppState((draft) => {
      draft.settings.aiTranscription.mode = "api";
    });
    await renderForm();
    expect(container.textContent).not.toContain(STREAMING_CLAIM);
    expect(container.textContent).not.toContain(BATCH_CLAIM);
  });

  it("discloses as soon as the key row is picked, before its value is typed", async () => {
    produceAppState((draft) => {
      draft.apiKeyById = {
        "key-1": {
          id: "key-1",
          name: "key-1",
          provider: "assemblyai",
          createdAt: "2026-01-01T00:00:00.000Z",
          keyFull: null,
        },
      };
      draft.settings.aiTranscription.mode = "api";
      draft.settings.aiTranscription.selectedApiKeyId = "key-1";
    });
    await renderForm();
    expect(container.textContent).toContain(STREAMING_CLAIM);
  });

  it("detects existing usable API keys and warns on keys needing re-entry", async () => {
    produceAppState((draft) => {
      draft.apiKeyById = {
        "key-usable": {
          id: "key-usable",
          name: "Groq",
          provider: "groq",
          createdAt: "2026-01-01T00:00:00.000Z",
          keyFull: "gsk-test",
          credentialStatus: "usable",
        },
        "key-stale": {
          id: "key-stale",
          name: "Deepgram",
          provider: "deepgram",
          createdAt: "2026-01-01T00:00:00.000Z",
          keyFull: null,
          credentialStatus: "needs_reentry",
        },
      };
      draft.settings.aiTranscription.mode = "api";
    });
    await renderForm();
    expect(container.textContent).toContain("saved API key");
    expect(container.textContent).toContain("Deepgram");
  });

  it("notes when external post-processing is enabled", async () => {
    selectLocalProvider();
    produceAppState((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
    });
    await renderForm();
    expect(container.textContent).toContain(
      "AI post-processing or Assistant Mode sends transcript text",
    );
  });
});
