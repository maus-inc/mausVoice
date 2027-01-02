// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { IntlProvider } from "react-intl";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { produceAppState, setAppState } from "../../../store";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import type { SystemCapabilities } from "../../../types/system-capabilities.types";
import type { LocalWhisperModel } from "../../../utils/local-transcription.utils";
import type {
  LocalSidecarDevice,
  LocalSidecarDownloadSnapshot,
} from "../../../sidecars/local-transcription.sidecar";

const mocks = vi.hoisted(() => ({
  refreshDevices: vi.fn(),
  refreshStatuses: vi.fn(),
  fallback: vi.fn(),
  selectModel: vi.fn(),
  download: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  delete: vi.fn(),
  setDevice: vi.fn(),
}));

vi.mock("../../../actions/settings-local-transcription.actions", () => ({
  refreshLocalTranscriptionDevices: mocks.refreshDevices,
  refreshLocalTranscriptionModelStatuses: mocks.refreshStatuses,
  selectValidLocalTranscriptionFallbackModel: mocks.fallback,
  selectLocalTranscriptionModel: mocks.selectModel,
  downloadLocalTranscriptionModel: mocks.download,
  pauseLocalTranscriptionModelDownload: mocks.pause,
  resumeLocalTranscriptionModelDownload: mocks.resume,
  cancelLocalTranscriptionModelDownload: mocks.cancel,
  requestLocalTranscriptionModelDelete: mocks.delete,
}));

vi.mock("../../../actions/user.actions", () => ({
  setPreferredTranscriptionDevice: mocks.setDevice,
}));

let capabilities: SystemCapabilities | null = {
  ramGb: 8,
  cpuCores: 4,
  gpus: [],
};

vi.mock("../../../hooks/system-capabilities.hooks", () => ({
  useSystemCapabilities: () => ({ capabilities, loading: false }),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import en from "../../../i18n/locales/en.json";
import { theme } from "../../../theme";

import { LocalModelManager } from "./LocalModelManager";

ensureUiHarness();

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const status = (
  model: LocalWhisperModel,
  {
    downloaded,
    checked,
    valid,
    validationError = null,
  }: {
    downloaded: boolean;
    checked: boolean;
    valid: boolean;
    validationError?: string | null;
  },
) => ({
  model,
  downloaded,
  checked,
  valid,
  fileBytes: downloaded ? 1024 : null,
  validationError,
});

type DownloadState = "pending" | "running" | "paused" | "completed" | "failed";

const seed = ({
  modelSize = "tiny",
  statuses = {},
  downloads = {},
  progress = 0.5,
  devices = [{ id: "cpu", name: "CPU", mode: "cpu" }],
  device = devices[0]?.id ?? "cpu",
  deletes = [],
  statusesLoaded = true,
  statusesLoading = false,
  statusesError = null,
}: {
  modelSize?: string;
  statuses?: Partial<Record<LocalWhisperModel, ReturnType<typeof status>>>;
  downloads?: Partial<Record<LocalWhisperModel, DownloadState>>;
  progress?: number | null;
  devices?: LocalSidecarDevice[];
  device?: string;
  deletes?: LocalWhisperModel[];
  statusesLoaded?: boolean;
  statusesLoading?: boolean;
  statusesError?: string | null;
} = {}) => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.aiTranscription.mode = "local";
    draft.settings.aiTranscription.modelSize = modelSize;
    draft.settings.aiTranscription.device = device;
    draft.settings.aiTranscription.availableDevices = devices;
    const management = draft.settings.aiTranscription.localModelManagement;
    management.modelStatusesLoaded = statusesLoaded;
    management.modelStatusesLoading = statusesLoading;
    management.modelStatusesError = statusesError;
    for (const [model, entry] of Object.entries(statuses)) {
      if (entry) {
        management.modelStatuses[model as LocalWhisperModel] = entry;
      }
    }
    for (const model of deletes) {
      management.modelDeletes[model] = true;
    }
    for (const [model, state] of Object.entries(downloads)) {
      if (state) {
        management.modelDownloads[model as LocalWhisperModel] = {
          jobId: `job-${model}`,
          model: model as LocalWhisperModel,
          status: state,
          bytesDownloaded: 100,
          totalBytes: 200,
          progress,
          error: state === "failed" ? "network down" : null,
        } satisfies LocalSidecarDownloadSnapshot;
      }
    }
  });
};

let mounted: { container: HTMLDivElement; root: Root } | null = null;

const renderManager = async (): Promise<{
  container: HTMLDivElement;
  root: Root;
}> => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        ThemeProvider,
        { theme },
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(LocalModelManager, {}),
        ),
      ),
    );
  });
  mounted = { container, root };
  return mounted;
};

const retire = async (): Promise<void> => {
  if (!mounted) {
    return;
  }
  const retired = mounted;
  mounted = null;
  await act(async () => {
    retired.root.unmount();
  });
  retired.container.remove();
};

/** Retires the mounted tree, seeds a new state and renders it again. */
const rerender = async (
  options: Parameters<typeof seed>[0] = {},
): Promise<{ container: HTMLDivElement; root: Root }> => {
  await retire();
  seed(options);
  return renderManager();
};

const buttonWithText = (
  container: HTMLElement,
  text: string,
): HTMLButtonElement | undefined =>
  Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text,
  );

const buttonLabelled = (
  container: HTMLElement,
  label: string,
): HTMLButtonElement | undefined =>
  Array.from(container.querySelectorAll("button")).find(
    (button) => button.getAttribute("aria-label") === label,
  );

const transferPill = (
  container: HTMLElement,
  model: string,
  state: string,
): HTMLButtonElement | undefined =>
  buttonLabelled(container, `Download options for ${model}, ${state}`);

const openTransferMenu = async (
  pill: HTMLButtonElement | undefined,
): Promise<HTMLElement[]> => {
  await act(async () => {
    pill?.click();
  });
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  );
};

const typeInto = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("LocalModelManager", () => {
  let container: HTMLDivElement;

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const mock of Object.values(mocks)) {
      mock.mockResolvedValue(undefined);
    }
    capabilities = { ramGb: 8, cpuCores: 4, gpus: [] };
    ({ container } = await rerender());
  });

  afterEach(async () => {
    await retire();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("lists every downloadable model with its size", () => {
    for (const name of [
      "NVIDIA Parakeet CTC 0.6B",
      "NVIDIA Parakeet TDT 0.6B",
      "NVIDIA Canary 1B",
      "SenseVoice",
      "Whisper Tiny",
      "Whisper Base",
      "Whisper Small",
      "Whisper Medium",
      "Whisper Large v3 Turbo",
      "Whisper Large v3",
    ]) {
      expect(container.textContent, name).toContain(name);
    }
    expect(container.textContent).toContain("613 MB");
    expect(container.textContent).toContain("3.1 GB");
    expect(container.textContent).toContain("10 models");
  });

  it("narrows the list from the search field and restores it on clear", async () => {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search models..."]',
    );
    expect(input).not.toBeNull();

    await typeInto(input as HTMLInputElement, "parakeet");

    expect(container.textContent).toContain("2 of 10 models");
    expect(container.textContent).toContain("NVIDIA Parakeet CTC 0.6B");
    expect(container.textContent).not.toContain("Whisper Large v3");

    await typeInto(input as HTMLInputElement, "");
    expect(container.textContent).toContain("Whisper Large v3");
  });

  it("shows a clearable empty state when nothing matches", async () => {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search models..."]',
    );
    await typeInto(input as HTMLInputElement, "zzzz");

    expect(container.textContent).toContain("No models match");
    expect(container.textContent).toContain('"zzzz"');

    const clear = buttonWithText(container, "Clear search");
    expect(clear).toBeDefined();
    act(() => {
      clear?.click();
    });

    expect(container.textContent).toContain("Whisper Large v3");
    // The button unmounts with the empty state it was part of, so focus has to
    // land in the field rather than fall back to the top of the dialog.
    expect(document.activeElement).toBe(input);
  });

  it("returns focus to the field when its own clear control is used", async () => {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search models..."]',
    );
    await typeInto(input as HTMLInputElement, "parakeet");

    const clear = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear search"]',
    );
    expect(clear).not.toBeNull();
    act(() => {
      clear?.click();
    });

    expect(container.textContent).toContain("10 models");
    expect(document.activeElement).toBe(input);
  });

  it("announces the filter result rather than only redrawing it", async () => {
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe("10 models");

    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search models..."]',
    );
    await typeInto(input as HTMLInputElement, "parakeet");

    expect(status?.textContent).toBe("2 of 10 models");
  });

  it("announces a transfer as it moves and says how it ended", async () => {
    await retire();
    ({ container } = await rerender({
      downloads: { tiny: "running" },
      progress: 0.5,
    }));

    const row = container.querySelector('[data-model-row="tiny"]');
    const live = row?.nextElementSibling;
    expect(live?.getAttribute("aria-live")).toBe("polite");
    expect(live?.textContent).toBe("Whisper Tiny, Downloading... 50%");

    // The job wrote every byte; the runtime has not confirmed the artifact.
    await act(async () => {
      produceAppState((draft) => {
        draft.settings.aiTranscription.localModelManagement.modelDownloads.tiny =
          {
            jobId: "job-tiny",
            model: "tiny",
            status: "completed",
            bytesDownloaded: 200,
            totalBytes: 200,
            progress: 1,
            error: null,
          } satisfies LocalSidecarDownloadSnapshot;
      });
    });
    expect(live?.textContent).toBe("Whisper Tiny, Verifying");

    await act(async () => {
      produceAppState((draft) => {
        draft.settings.aiTranscription.localModelManagement.modelDownloads.tiny =
          undefined;
        draft.settings.aiTranscription.localModelManagement.modelStatuses.tiny =
          status("tiny", { downloaded: true, valid: true, checked: true });
      });
    });
    expect(live?.textContent).toBe("Whisper Tiny, Downloaded");
  });

  it("stays silent when the first status read settles a row", async () => {
    await retire();
    seed({
      statuses: {
        tiny: status("tiny", { downloaded: true, valid: true, checked: true }),
      },
    });
    ({ container } = await renderManager());

    const row = container.querySelector('[data-model-row="tiny"]');
    expect(row?.nextElementSibling?.textContent).toBe("");
  });

  it("finds models by the runtime they run on, and ranks the two columns", async () => {
    const input = container.querySelector('input[type="search"]');
    expect(input).not.toBeNull();

    await typeInto(input as HTMLInputElement, "sherpa-onnx");
    expect(container.textContent).toContain("1 of 10 models");
    expect(container.textContent).toContain("SenseVoice");

    await typeInto(input as HTMLInputElement, "onnx runtime");
    expect(container.textContent).toContain("3 of 10 models");

    const speed = container.querySelector('[aria-label^="Speed:"]');
    const accuracy = container.querySelector('[aria-label^="Accuracy:"]');
    expect(speed?.getAttribute("aria-label")).toMatch(/^Speed: [1-6] of 6\. /);
    expect(accuracy?.getAttribute("aria-label")).toMatch(
      /^Accuracy: [1-6] of 6\. /,
    );
  });

  it("draws each scale label once above the list and keeps it in every bar's name", async () => {
    await retire();
    ({ container } = await renderManager());
    const labels = container.querySelector("[data-scale-column-labels]");
    expect(labels?.textContent).toBe("SpeedAccuracy");
    expect(labels?.getAttribute("aria-hidden")).toBe("true");
    // The label sits outside every row, so a row's text never repeats it.
    for (const row of container.querySelectorAll("[data-model-row]")) {
      expect(row.textContent).not.toContain("Speed");
      expect(row.textContent).not.toContain("Accuracy");
    }
    const bars = container.querySelectorAll(
      '[data-model-row] [role="img"][aria-label^="Speed:"], [data-model-row] [role="img"][aria-label^="Accuracy:"]',
    );
    // Ten models, two columns each, and the words still reach assistive tech.
    expect(bars).toHaveLength(20);
  });

  it("makes an installed, validated model selectable by a labelled button", async () => {
    await retire();
    seed({
      statuses: {
        tiny: status("tiny", { downloaded: true, checked: true, valid: true }),
        base: status("base", { downloaded: true, checked: true, valid: true }),
      },
    });
    ({ container } = await renderManager());

    const useBase = buttonLabelled(container, "Use Whisper Base");
    expect(useBase).toBeDefined();
    expect(container.textContent).toContain("Selected");
    // The active model is not offered as another action.
    expect(buttonLabelled(container, "Use Whisper Tiny")).toBeUndefined();

    await act(async () => {
      useBase?.click();
    });
    expect(mocks.selectModel).toHaveBeenCalledWith("base");
  });

  it("names the retry action when a transfer failed", async () => {
    await retire();
    ({ container } = await rerender({ downloads: { tiny: "failed" } }));

    expect(buttonWithText(container, "Retry")).toBeDefined();
    // The pill reads Retry, so the control's name must not still say Download.
    expect(buttonLabelled(container, "Retry Whisper Tiny")).toBeDefined();
    expect(buttonLabelled(container, "Download Whisper Tiny")).toBeUndefined();
  });

  it("never routes a nested action through model selection", async () => {
    const download = buttonLabelled(container, "Download Whisper Base");
    expect(download).toBeDefined();

    await act(async () => {
      download?.click();
    });

    expect(mocks.download).toHaveBeenCalledWith("base");
    expect(mocks.selectModel).not.toHaveBeenCalled();
  });

  it("offers validation for a downloaded model that was never checked", async () => {
    await retire();
    seed({
      statuses: {
        base: status("base", {
          downloaded: true,
          checked: false,
          valid: false,
        }),
      },
    });
    ({ container } = await renderManager());

    expect(container.textContent).toContain("Unchecked");
    expect(buttonLabelled(container, "Use Whisper Base")).toBeDefined();
    // An unchecked install can still be removed without validating it first.
    expect(buttonLabelled(container, "Delete Whisper Base")).toBeDefined();
  });

  it("reports a running transfer through one menu pill, not a download button", async () => {
    await retire();
    ({ container } = await rerender({ downloads: { tiny: "running" } }));

    expect(container.textContent).toContain("Downloading...");
    expect(container.textContent).toContain("50%");
    expect(buttonLabelled(container, "Download Whisper Tiny")).toBeUndefined();
    const pill = transferPill(container, "Whisper Tiny", "50% done");
    expect(pill).toBeDefined();
    expect(pill?.getAttribute("aria-haspopup")).toBe("menu");
    expect(pill?.getAttribute("aria-expanded")).toBeNull();

    const items = await openTransferMenu(pill);
    expect(items.map((item) => item.textContent)).toEqual([
      "Downloaded 100 B of 200 B",
      "Pause download",
      "Cancel download",
    ]);
    // The byte line reports the transfer, so it must not read as an action.
    expect(items[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector('[role="menu"]')?.getAttribute("aria-label"),
    ).toBe("Download options for Whisper Tiny");
    await act(async () => {
      items[1]?.click();
    });
    expect(mocks.pause).toHaveBeenCalledWith("tiny");
  });

  it("draws an empty ring and says Starting before a fraction arrives", async () => {
    await retire();
    ({ container } = await rerender({
      downloads: { tiny: "running" },
      progress: null,
    }));

    const pill = transferPill(container, "Whisper Tiny", "starting");
    expect(pill).toBeDefined();
    expect(pill?.textContent).toContain("Starting");
    // A zero-length arc with a round cap paints a dot, which reads as progress
    // that was never reported. Only the track is drawn until a fraction exists.
    expect(pill?.querySelectorAll("circle")).toHaveLength(1);

    // A real fraction draws the arc on the same track.
    await retire();
    ({ container } = await rerender({
      downloads: { tiny: "running" },
      progress: 0.42,
    }));
    const running = transferPill(container, "Whisper Tiny", "42% done");
    const arcs = Array.from(running?.querySelectorAll("circle") ?? []).filter(
      (circle) => circle.getAttribute("stroke-dasharray") !== null,
    );
    expect(arcs).toHaveLength(1);
    expect(arcs[0].getAttribute("stroke-linecap")).toBe("round");
  });

  it("resumes a paused transfer", async () => {
    await retire();
    ({ container } = await rerender({ downloads: { tiny: "paused" } }));

    expect(container.textContent).toContain("Paused");
    const pill = transferPill(container, "Whisper Tiny", "50% done");
    expect(pill).toBeDefined();
    const items = await openTransferMenu(pill);
    expect(items.map((item) => item.textContent)).toEqual([
      "Downloaded 100 B of 200 B",
      "Resume download",
      "Cancel download",
    ]);
    await act(async () => {
      items[1]?.click();
    });
    expect(mocks.resume).toHaveBeenCalledWith("tiny");
  });

  it("keeps a failed download visible with retry and its details", async () => {
    await retire();
    ({ container } = await rerender({ downloads: { tiny: "failed" } }));

    expect(container.textContent).toContain("Failed");
    const retry = buttonWithText(container, "Retry");
    expect(retry).toBeDefined();
    // The raw backend text stays behind the disclosure, not in the row.
    const raw = container.querySelector("pre");
    expect(raw?.textContent).toContain("network down");
    expect(raw?.closest(".MuiCollapse-root")?.className).toContain(
      "MuiCollapse-hidden",
    );

    const details = buttonWithText(container, "Details");
    expect(details?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      details?.click();
    });

    expect(raw?.closest(".MuiCollapse-root")?.className).not.toContain(
      "MuiCollapse-hidden",
    );
    expect(buttonWithText(container, "Hide details")).toBeDefined();

    await act(async () => {
      retry?.click();
    });
    expect(mocks.download).toHaveBeenCalledWith("tiny");
  });

  it("never nests the details toggle inside the row's select button", async () => {
    await retire();
    seed({
      statuses: {
        tiny: status("tiny", {
          downloaded: true,
          checked: false,
          valid: false,
        }),
        base: status("base", { downloaded: true, checked: true, valid: true }),
      },
    });
    ({ container } = await renderManager());

    // Base is selectable, so its identity is a button; a failing row is not,
    // so the two can never put a button inside a button.
    expect(container.querySelector("button button")).toBeNull();
    expect(buttonLabelled(container, "Use Whisper Base")).toBeDefined();
  });

  it("does not offer a re-download when the runtime itself is missing", async () => {
    await retire();
    seed({
      statuses: {
        "canary-1b": status("canary-1b", {
          downloaded: true,
          checked: true,
          valid: false,
          validationError:
            "cannot validate 'canary-1b' without a working ONNX Runtime",
        }),
      },
    });
    ({ container } = await renderManager());

    expect(container.textContent).toContain("Won't run");
    expect(
      buttonLabelled(container, "Download NVIDIA Canary 1B"),
    ).toBeUndefined();
    expect(buttonLabelled(container, "Delete NVIDIA Canary 1B")).toBeDefined();
  });

  it("prints a machine-fit warning as the row's own line", async () => {
    await retire();
    capabilities = { ramGb: 8, cpuCores: 4, gpus: [] };
    ({ container } = await renderManager());

    const lines = Array.from(container.querySelectorAll("p")).map(
      (line) => line.textContent,
    );
    expect(lines).toContain("Too heavy for this device");
    expect(lines).toContain("May be slow on this device");
    // The blurb it replaced is not printed twice.
    expect(
      lines.filter((line) => line === "Too heavy for this device"),
    ).toHaveLength(1);
  });

  it("keeps one pill on a model that will not load and offers the retry beside the error", async () => {
    await retire();
    seed({
      statuses: {
        tiny: status("tiny", {
          downloaded: true,
          checked: true,
          valid: false,
          validationError: "corrupt ggml header",
        }),
      },
    });
    ({ container } = await renderManager());

    expect(container.textContent).toContain("Check failed");
    expect(buttonLabelled(container, "Delete Whisper Tiny")).toBeDefined();
    // The retry can never overlap the delete pill, so it does not share the
    // fixed action column with it.
    expect(buttonLabelled(container, "Download Whisper Tiny")).toBeUndefined();

    const retry = buttonWithText(container, "Download again");
    expect(retry).toBeDefined();
    expect(retry?.closest(".MuiCollapse-root")?.className).toContain(
      "MuiCollapse-hidden",
    );

    await act(async () => {
      buttonWithText(container, "Details")?.click();
    });
    await act(async () => {
      buttonWithText(container, "Download again")?.click();
    });
    expect(mocks.download).toHaveBeenCalledWith("tiny");
  });

  it("scans again when a status map lands while the first scan is running", async () => {
    await retire();
    // The default mount ran a scan of its own, so its call would be read as
    // this test's first scan and shift every arrival by one.
    mocks.fallback.mockClear();
    seed({
      statuses: {
        tiny: status("tiny", {
          downloaded: false,
          checked: false,
          valid: false,
        }),
      },
    });
    const arriving = ["base", "small"] as const;
    mocks.fallback.mockImplementation(async () => {
      const call = mocks.fallback.mock.calls.length;
      const model = arriving[call - 1];
      if (!model) {
        return;
      }
      produceAppState((draft) => {
        draft.settings.aiTranscription.localModelManagement.modelStatuses[
          model
        ] = status(model, {
          downloaded: false,
          checked: false,
          valid: false,
        });
      });
    });
    ({ container } = await renderManager());

    // A read that lands during the second scan still buys a third, which the
    // fixed two-pass loop dropped.
    await vi.waitFor(() => expect(mocks.fallback).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fallback).toHaveBeenCalledTimes(3);
  });

  it("holds the fallback while the active model is being deleted", async () => {
    await retire();
    const before = mocks.fallback.mock.calls.length;
    seed({
      modelSize: "tiny",
      statuses: {
        tiny: status("tiny", { downloaded: true, checked: true, valid: true }),
      },
      deletes: ["tiny"],
    });
    ({ container } = await renderManager());
    await act(async () => {
      await Promise.resolve();
    });

    // A delete that fails leaves the model installed, so the selection must
    // not move until the outcome is known.
    expect(mocks.fallback.mock.calls.length).toBe(before);
  });

  it("speaks for the catalogue while the first status read is open", async () => {
    await retire();
    seed({ statusesLoaded: false, statusesLoading: true });
    ({ container } = await renderManager());

    const regions = () =>
      Array.from(container.querySelectorAll('[role="status"]'));
    expect(regions().map((node) => node.textContent)).toContain(
      "Checking the local models.",
    );

    await act(async () => {
      produceAppState((draft) => {
        draft.settings.aiTranscription.localModelManagement.modelStatusesLoaded = true;
      });
    });
    expect(regions().map((node) => node.textContent)).not.toContain(
      "Checking the local models.",
    );
  });

  it("stops saying it is checking once the status read fails", async () => {
    await retire();
    seed({
      statusesLoaded: false,
      statusesLoading: false,
      statusesError: "sidecar unreachable",
    });
    ({ container } = await renderManager());

    // The read is over even though nothing loaded, so the region stops
    // claiming a check is running and the notice below speaks instead.
    const regions = () =>
      Array.from(container.querySelectorAll('[role="status"]'));
    expect(regions().map((node) => node.textContent)).not.toContain(
      "Checking the local models.",
    );
    expect(container.textContent).toContain("Could not read the local models.");
  });

  it("names the chosen GPU when the machine has more than one", async () => {
    await retire();
    seed({
      device: "gpu:1",
      devices: [
        { id: "cpu", name: "CPU", mode: "cpu" },
        { id: "gpu:0", name: "NVIDIA GeForce RTX 4060", mode: "gpu" },
        { id: "gpu:1", name: "NVIDIA GeForce RTX 3060", mode: "gpu" },
      ],
    });
    ({ container } = await renderManager());

    const select = container.querySelector(".MuiSelect-select");
    expect(select?.textContent).toBe("NVIDIA GeForce RTX 3060");
  });

  it("offers the retry on a model that will not load with no error text", async () => {
    await retire();
    seed({
      statuses: {
        tiny: status("tiny", {
          downloaded: true,
          checked: true,
          valid: false,
          validationError: null,
        }),
      },
    });
    ({ container } = await renderManager());

    expect(buttonLabelled(container, "Delete Whisper Tiny")).toBeDefined();
    const retry = buttonWithText(container, "Download again");
    expect(retry).toBeDefined();
    // With no text to disclose there is no Details toggle, so the retry has to
    // sit outside the collapse or nothing could ever reveal it.
    expect(retry?.closest(".MuiCollapse-root")).toBeNull();

    await act(async () => {
      retry?.click();
    });
    expect(mocks.download).toHaveBeenCalledWith("tiny");
  });

  it("asks for an installed model to be deleted from its own row", async () => {
    await retire();
    seed({
      statuses: {
        base: status("base", { downloaded: true, checked: true, valid: true }),
      },
    });
    ({ container } = await renderManager());

    const del = buttonLabelled(container as HTMLElement, "Delete Whisper Base");
    expect(del).toBeDefined();
    await act(async () => {
      del?.click();
    });
    expect(mocks.delete).toHaveBeenCalledWith("base");
    expect(mocks.selectModel).not.toHaveBeenCalled();
  });

  it("says the device is still being read rather than guessing", async () => {
    await retire();
    ({ container } = await rerender({ statusesLoaded: false }));

    expect(container.textContent).toContain("Checking");
    expect(buttonLabelled(container, "Download Whisper Tiny")).toBeUndefined();
    expect(buttonLabelled(container, "Use Whisper Tiny")).toBeUndefined();
  });

  it("reports the real hardware and hides a device picker with one device", () => {
    expect(container.textContent).toContain("8 GB RAM");
    expect(container.textContent).toContain("4 cores");
    expect(container.textContent).toContain("No GPU");
    // One device is not a choice, so the picker stays out of the line.
    expect(
      container.querySelector('[aria-label="Processing device"]'),
    ).toBeNull();
  });

  it("offers the device picker once there is a second device", () => {
    act(() => {
      seed({
        devices: [
          { id: "cpu", name: "CPU", mode: "cpu" },
          { id: "gpu:0", name: "NVIDIA GeForce RTX 4060", mode: "gpu" },
        ],
      });
    });
    expect(
      container.querySelector('[aria-label="Processing device"]'),
    ).not.toBeNull();
  });

  it("keeps the device picker when the capability read fails", async () => {
    await retire();
    // The picker reads the device list, not the capability summary, so a
    // failed capability read must not take the choice away.
    capabilities = null;
    seed({
      devices: [
        { id: "cpu", name: "CPU", mode: "cpu" },
        { id: "gpu:0", name: "NVIDIA GeForce RTX 4060", mode: "gpu" },
      ],
    });
    ({ container } = await renderManager());

    expect(container.textContent).toContain("Device details unavailable");
    expect(
      container.querySelector('[aria-label="Processing device"]'),
    ).not.toBeNull();
    capabilities = { ramGb: 8, cpuCores: 4, gpus: [] };
  });

  it("names the GPU and the families it does not accelerate", async () => {
    await retire();
    capabilities = {
      ramGb: 16,
      cpuCores: 8,
      gpus: [
        {
          name: "NVIDIA GeForce RTX 4060",
          vendor: 0x10de,
          device: 1,
          deviceType: "DiscreteGpu",
          backend: "Vulkan",
        },
      ],
    };
    seed({
      devices: [
        { id: "cpu", name: "CPU", mode: "cpu" },
        { id: "gpu:0", name: "NVIDIA GeForce RTX 4060", mode: "gpu" },
      ],
    });
    ({ container } = await renderManager());

    expect(container.textContent).toContain("NVIDIA GeForce RTX 4060");
    expect(container.textContent).toContain(
      "Whisper can use the GPU. Parakeet, Canary and SenseVoice run on the CPU.",
    );
  });

  it("keeps independent downloads apart", () => {
    act(() => {
      seed({
        statuses: {},
        downloads: { tiny: "running", base: "paused" },
      });
    });
    expect(transferPill(container, "Whisper Tiny", "50% done")).toBeDefined();
    expect(transferPill(container, "Whisper Base", "50% done")).toBeDefined();
  });

  it("restores an in-flight download after the surface remounts", async () => {
    await retire();
    seed({ downloads: { tiny: "running" } });
    ({ container } = await renderManager());
    expect(transferPill(container, "Whisper Tiny", "50% done")).toBeDefined();

    // The second mount seeds nothing, so only a store that kept the transfer
    // while the surface was gone can draw it again.
    await retire();
    ({ container } = await renderManager());
    const pill = transferPill(container, "Whisper Tiny", "50% done");
    expect(pill).toBeDefined();
    const items = await openTransferMenu(pill);
    expect(items.map((item) => item.textContent)).toEqual([
      "Downloaded 100 B of 200 B",
      "Pause download",
      "Cancel download",
    ]);
    await act(async () => {
      items[2]?.click();
    });
    expect(mocks.cancel).toHaveBeenCalledWith("tiny");
  });

  it("keeps a GPU preference while the machine facts stay honest", () => {
    act(() => {
      seed({
        statuses: {
          base: status("base", {
            downloaded: true,
            checked: true,
            valid: true,
          }),
        },
        devices: [
          { id: "gpu:0", name: "GPU", mode: "gpu" },
          { id: "cpu", name: "CPU", mode: "cpu" },
        ],
      });
    });
    expect(container.textContent).toContain("No GPU");
    expect(container.textContent).not.toContain("Device list unavailable");
  });

  it("says the device list is unavailable instead of an empty form", () => {
    act(() => {
      seed({ devices: [] });
    });
    expect(container.textContent).toContain("Device list unavailable");
  });

  it("explains blank rows when the status read fails and retries on demand", async () => {
    ({ container } = await rerender({
      statusesLoaded: false,
      statusesError: "sidecar did not start",
    }));

    expect(container.textContent).toContain("Could not read the local models.");
    expect(container.textContent).not.toContain("sidecar did not start");

    mocks.refreshStatuses.mockClear();
    const retry = buttonWithText(container, "Retry");
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
    });
    expect(mocks.refreshStatuses).toHaveBeenCalled();
  });

  it("keeps the warning off the list once the read succeeds", () => {
    act(() => {
      seed({ statusesLoaded: true, statusesError: null });
    });
    expect(container.textContent).not.toContain(
      "Could not read the local models.",
    );
  });
});
