import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import {
  createEmptyLocalTranscriptionModelStatusMap,
  type LocalTranscriptionModelStatusMap,
} from "../state/settings.state";
import {
  getAppState,
  produceAppState,
  setAppState,
  useAppStore,
} from "../store";
import {
  type LocalWhisperModel,
  LOCAL_WHISPER_MODELS,
} from "../utils/local-transcription.utils";
import type { LocalSidecarDownloadSnapshot } from "../sidecars/local-transcription.sidecar";
import { resolveLocalModelPresentation } from "../utils/local-model-presentation";
import { showErrorSnackbar, showSnackbar } from "./app.actions";
import {
  cancelLocalTranscriptionModelDownload,
  deleteLocalTranscriptionModel,
  downloadLocalTranscriptionModel,
  refreshLocalTranscriptionModelStatuses,
  resumeLocalTranscriptionModelDownload,
  selectLocalTranscriptionModel,
  selectValidLocalTranscriptionFallbackModel,
  MODEL_DELETE_UNDO_MS,
  requestLocalTranscriptionModelDelete,
  undoLocalTranscriptionModelDelete,
} from "./settings-local-transcription.actions";

const { manager, setPreferredModel } = vi.hoisted(() => ({
  manager: {
    listModelStatuses: vi.fn(),
    getModelStatus: vi.fn(),
    deleteModel: vi.fn(),
    downloadModel: vi.fn(),
    cancelModelDownload: vi.fn(),
  },
  setPreferredModel: vi.fn(),
}));

vi.mock("../sidecars", () => ({
  getLocalTranscriptionSidecarManager: () => manager,
}));
vi.mock("./user.actions", () => ({
  setPreferredTranscriptionDevice: vi.fn(),
  setPreferredTranscriptionModelSize: setPreferredModel,
}));
vi.mock("./app.actions", () => ({
  showErrorSnackbar: vi.fn(),
  showSnackbar: vi.fn(),
}));

const status = (
  model: LocalWhisperModel,
  downloaded: boolean,
  valid: boolean,
) => ({
  model,
  downloaded,
  valid,
  checked: valid,
  fileBytes: downloaded ? 1 : null,
  validationError: valid ? null : "damaged",
});

const statusMap = (
  entries: Partial<Record<LocalWhisperModel, ReturnType<typeof status>>>,
): LocalTranscriptionModelStatusMap => {
  const map = createEmptyLocalTranscriptionModelStatusMap();
  for (const [model, entry] of Object.entries(entries)) {
    map[model as LocalWhisperModel] = entry ?? null;
  }
  return map;
};

const seedState = ({
  modelSize,
  statuses,
}: {
  modelSize: string;
  statuses: LocalTranscriptionModelStatusMap;
}) => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.aiTranscription.mode = "local";
    draft.settings.aiTranscription.modelSize = modelSize;
    draft.settings.aiTranscription.localModelManagement.modelStatuses =
      statuses;
  });
};

describe("selectValidLocalTranscriptionFallbackModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips a downloaded model that fails validation", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(
          model === "tiny"
            ? status("tiny", true, false)
            : status("base", true, true),
        ),
    );

    await selectValidLocalTranscriptionFallbackModel();

    expect(manager.getModelStatus).toHaveBeenCalledWith({
      model: "tiny",
      preferGpu: false,
      validate: true,
    });
    expect(setPreferredModel).toHaveBeenCalledWith("base");
  });

  it("does not overwrite a model the user selects during validation", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) => {
        if (model === "tiny") {
          produceAppState((draft) => {
            draft.settings.aiTranscription.modelSize = "small";
          });
          return Promise.resolve(status("tiny", true, false));
        }
        return Promise.resolve(status("base", true, true));
      },
    );

    await selectValidLocalTranscriptionFallbackModel();

    expect(setPreferredModel).not.toHaveBeenCalled();
  });
});

describe("refreshLocalTranscriptionModelStatuses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validates a model selected while the list request is in flight", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockImplementation(() => {
      produceAppState((draft) => {
        draft.settings.aiTranscription.modelSize = "base";
      });
      return Promise.resolve(
        statusMap({
          tiny: status("tiny", true, true),
          base: status("base", true, true),
        }),
      );
    });
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, true, model === "base")),
    );

    await refreshLocalTranscriptionModelStatuses();

    expect(manager.getModelStatus).toHaveBeenCalledTimes(2);
    const statuses =
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses;
    expect(statuses.tiny).toMatchObject({ downloaded: true, valid: false });
    expect(statuses.base).toMatchObject({ downloaded: true, valid: true });
  });

  it("follows a second selection change made during validation", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockImplementation(() =>
      Promise.resolve(
        statusMap({
          tiny: status("tiny", true, true),
          base: status("base", true, true),
          small: status("small", true, true),
        }),
      ),
    );
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) => {
        if (model === "tiny") {
          produceAppState((draft) => {
            draft.settings.aiTranscription.modelSize = "base";
          });
        } else if (model === "base") {
          produceAppState((draft) => {
            draft.settings.aiTranscription.modelSize = "small";
          });
        }
        return Promise.resolve(status(model, true, true));
      },
    );

    await refreshLocalTranscriptionModelStatuses();

    expect(manager.getModelStatus).toHaveBeenCalledTimes(3);
    const statuses =
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses;
    expect(statuses.small).toMatchObject({ downloaded: true, valid: true });
  });

  it("stops a superseded refresh from validating the new selection", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockImplementation(() =>
      Promise.resolve(
        statusMap({
          tiny: status("tiny", true, true),
          base: status("base", true, true),
        }),
      ),
    );
    let resolveTiny: ((value: ReturnType<typeof status>) => void) | undefined;
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) => {
        if (model === "tiny" && !resolveTiny) {
          return new Promise<ReturnType<typeof status>>((resolve) => {
            resolveTiny = resolve;
          });
        }
        return Promise.resolve(status(model, true, true));
      },
    );

    const first = refreshLocalTranscriptionModelStatuses();
    await vi.waitFor(() =>
      expect(manager.getModelStatus).toHaveBeenCalledTimes(1),
    );
    produceAppState((draft) => {
      draft.settings.aiTranscription.modelSize = "base";
    });
    const second = refreshLocalTranscriptionModelStatuses();
    await second;
    resolveTiny?.(status("tiny", true, true));
    await first;

    expect(
      manager.getModelStatus.mock.calls.map(([args]) => args.model),
    ).toEqual(["tiny", "base"]);
  });

  it("does not let an API-mode call supersede a local refresh", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    let resolveList:
      ((value: LocalTranscriptionModelStatusMap) => void) | undefined;
    manager.listModelStatuses.mockImplementation(
      () =>
        new Promise<LocalTranscriptionModelStatusMap>((resolve) => {
          resolveList = resolve;
        }),
    );
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, true, true)),
    );

    const local = refreshLocalTranscriptionModelStatuses();
    await vi.waitFor(() =>
      expect(manager.listModelStatuses).toHaveBeenCalledTimes(1),
    );
    produceAppState((draft) => {
      draft.settings.aiTranscription.mode = "api";
    });
    await expect(refreshLocalTranscriptionModelStatuses()).resolves.toBeNull();
    resolveList?.(statusMap({ tiny: status("tiny", true, true) }));
    await local;

    expect(
      getAppState().settings.aiTranscription.localModelManagement
        .modelStatusesLoading,
    ).toBe(false);
  });

  it("keeps the newest result when an older refresh resolves last", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    let resolveFirst:
      ((value: LocalTranscriptionModelStatusMap) => void) | undefined;
    let listCalls = 0;
    manager.listModelStatuses.mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        return new Promise<LocalTranscriptionModelStatusMap>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(statusMap({ tiny: status("tiny", false, false) }));
    });
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, false, false)),
    );

    const first = refreshLocalTranscriptionModelStatuses();
    const second = refreshLocalTranscriptionModelStatuses();
    await second;
    resolveFirst?.(statusMap({ tiny: status("tiny", true, true) }));
    await first;

    const statuses =
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses;
    expect(statuses.tiny).toMatchObject({ downloaded: false, valid: false });
  });
});

const downloadSnapshot = (
  status:
    "pending" | "running" | "paused" | "completed" | "failed" | "canceled",
  overrides: Partial<LocalSidecarDownloadSnapshot> = {},
): LocalSidecarDownloadSnapshot => ({
  jobId: "job-1",
  model: "tiny" as LocalWhisperModel,
  status,
  bytesDownloaded: 1,
  totalBytes: 2,
  progress: 0.5,
  error: null,
  ...overrides,
});

const seedDownload = (snapshot: ReturnType<typeof downloadSnapshot>) => {
  seedState({ modelSize: "tiny", statuses: statusMap({}) });
  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelDownloads.tiny =
      snapshot;
  });
};

describe("downloadLocalTranscriptionModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, false, false)),
    );
  });

  it("keeps a failed attempt in the row instead of resetting to Download", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    seedDownload(downloadSnapshot("running"));
    // A seeded running snapshot is "in progress", so start from idle instead.
    produceAppState((draft) => {
      delete draft.settings.aiTranscription.localModelManagement.modelDownloads
        .tiny;
    });
    manager.downloadModel.mockRejectedValue(new Error("network down"));

    await downloadLocalTranscriptionModel("tiny");

    const download =
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny;
    expect(download).toMatchObject({
      status: "failed",
      error: "network down",
    });
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalled();
  });

  it("records a failure that happened before any progress arrived", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.downloadModel.mockRejectedValue(new Error("request failed"));

    await downloadLocalTranscriptionModel("tiny");

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toMatchObject({ status: "failed", error: "request failed" });
  });

  it("clears the completed snapshot when the model then fails to load", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.downloadModel.mockImplementation(
      async ({ onProgress }: { onProgress?: (snapshot: unknown) => void }) => {
        onProgress?.(downloadSnapshot("completed", { progress: 1 }));
        throw new Error(
          "cannot validate 'tiny' without a working ONNX Runtime",
        );
      },
    );
    const failedCheck = {
      ...status("tiny", true, false),
      checked: true,
      validationError: "cannot validate 'tiny' without a working ONNX Runtime",
    };
    manager.listModelStatuses.mockResolvedValue(
      statusMap({ tiny: failedCheck }),
    );
    manager.getModelStatus.mockResolvedValue(failedCheck);

    await downloadLocalTranscriptionModel("tiny");

    // The bytes arrived, so the row must report the load failure, not a
    // permanent verification spinner.
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: true, checked: true, valid: false });
  });

  it("publishes the installed row in the same write that clears the transfer", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.downloadModel.mockResolvedValue(status("tiny", true, true));
    // The refresh that follows the transfer sees nothing, which is what a
    // status read that races the write returns. The row must not pass through a
    // state where the transfer is gone and the model still reads as absent.
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));

    const observed: Array<{ transfer: boolean; installed: boolean }> = [];
    const unsubscribe = useAppStore.subscribe((state) => {
      const management = state.settings.aiTranscription.localModelManagement;
      observed.push({
        transfer: management.modelDownloads.tiny !== undefined,
        installed: management.modelStatuses.tiny?.downloaded === true,
      });
    });

    await downloadLocalTranscriptionModel("tiny");
    unsubscribe();

    // The first state after the transfer ends must already carry the installed
    // status. Clearing the transfer on its own would show Download again.
    expect(observed.find((entry) => !entry.transfer)).toEqual({
      transfer: false,
      installed: true,
    });
  });

  it("keeps a paused job paused and says why the resume failed", async () => {
    seedDownload(downloadSnapshot("paused"));
    manager.downloadModel.mockRejectedValue(new Error("sidecar gone"));

    await downloadLocalTranscriptionModel("tiny");

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toMatchObject({ status: "paused" });
    // The row stays resumable, so the failure has to be spoken: otherwise the
    // Resume press does nothing and nothing says why.
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalledWith(
      expect.stringContaining("sidecar gone"),
    );
  });

  it("does not start a second transfer for a model already downloading", async () => {
    seedDownload(downloadSnapshot("running"));

    await downloadLocalTranscriptionModel("tiny");

    expect(manager.downloadModel).not.toHaveBeenCalled();
  });
});

describe("selectLocalTranscriptionModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("selects an already validated model without loading it again", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({ base: status("base", true, true) }),
    });

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(true);

    expect(manager.getModelStatus).not.toHaveBeenCalled();
    expect(setPreferredModel).toHaveBeenCalledWith("base");
  });

  it("validates a downloaded but unchecked model before selecting it", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        base: {
          ...status("base", true, false),
          checked: false,
          validationError: null,
        },
      }),
    });
    manager.getModelStatus.mockResolvedValue(status("base", true, true));

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(true);

    expect(manager.getModelStatus).toHaveBeenCalledWith({
      model: "base",
      preferGpu: false,
      validate: true,
    });
    expect(setPreferredModel).toHaveBeenCalledWith("base");
    const management =
      getAppState().settings.aiTranscription.localModelManagement;
    expect(management.modelStatuses.base).toMatchObject({ valid: true });
    expect(management.modelSelectionValidations.base).toBeUndefined();
  });

  it("refuses a model that fails its check and keeps the status", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        "canary-1b": {
          ...status("canary-1b", true, false),
          checked: false,
          validationError: null,
        },
      }),
    });
    manager.getModelStatus.mockResolvedValue({
      ...status("canary-1b", true, false),
      checked: true,
      validationError: "digest mismatch",
    });

    await expect(selectLocalTranscriptionModel("canary-1b")).resolves.toBe(
      false,
    );

    expect(setPreferredModel).not.toHaveBeenCalled();
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalledWith(
      "digest mismatch",
    );
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses[
        "canary-1b"
      ],
    ).toMatchObject({ valid: false, checked: true });
  });

  it("does not overwrite a model the user picks while the check runs", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        base: { ...status("base", true, false), checked: false },
      }),
    });
    manager.getModelStatus.mockImplementation(() => {
      produceAppState((draft) => {
        draft.settings.aiTranscription.modelSize = "small";
      });
      return Promise.resolve(status("base", true, true));
    });

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(false);

    expect(setPreferredModel).not.toHaveBeenCalled();
  });

  it("lets the later choice win when the earlier check finishes first", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: { ...status("base", true, false), checked: false },
        medium: { ...status("medium", true, false), checked: false },
      }),
    });
    const settle: Record<string, () => void> = {};
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        new Promise((resolve) => {
          settle[model] = () => resolve(status(model, true, true));
        }),
    );

    const first = selectLocalTranscriptionModel("base");
    await vi.waitFor(() => expect(settle.base).toBeDefined());
    const second = selectLocalTranscriptionModel("medium");
    await vi.waitFor(() => expect(settle.medium).toBeDefined());

    // The first click answers first and must not take the selection.
    settle.base();
    await expect(first).resolves.toBe(false);
    expect(setPreferredModel).not.toHaveBeenCalled();

    settle.medium();
    await expect(second).resolves.toBe(true);
    expect(setPreferredModel).toHaveBeenCalledWith("medium");
  });

  it("keeps a checked model chosen while an earlier check is pending", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: { ...status("tiny", true, true), checked: true, valid: true },
        base: { ...status("base", true, false), checked: false },
      }),
    });
    const settle: Record<string, () => void> = {};
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        new Promise((resolve) => {
          settle[model] = () => resolve(status(model, true, true));
        }),
    );

    const pending = selectLocalTranscriptionModel("base");
    await vi.waitFor(() => expect(settle.base).toBeDefined());
    // The user goes back to the model that was saved when the check started,
    // which passes the saved-model comparison on its own.
    await expect(selectLocalTranscriptionModel("tiny")).resolves.toBe(true);
    expect(setPreferredModel).toHaveBeenLastCalledWith("tiny");

    settle.base();
    await expect(pending).resolves.toBe(false);
    expect(setPreferredModel).toHaveBeenCalledTimes(1);
  });

  it("refuses a model that is not downloaded", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(false);

    expect(manager.getModelStatus).not.toHaveBeenCalled();
    expect(setPreferredModel).not.toHaveBeenCalled();
  });

  it("refuses a model whose last check failed", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        base: {
          ...status("base", true, false),
          checked: true,
          validationError: "damaged",
        },
      }),
    });

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(false);

    expect(manager.getModelStatus).not.toHaveBeenCalled();
    expect(setPreferredModel).not.toHaveBeenCalled();
  });

  it("ignores a second selection request while a check is running", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        base: { ...status("base", true, false), checked: false },
      }),
    });
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelSelectionValidations.base = true;
    });

    await expect(selectLocalTranscriptionModel("base")).resolves.toBe(false);

    expect(manager.getModelStatus).not.toHaveBeenCalled();
  });
});

describe("deleteLocalTranscriptionModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stops reporting the artifact and selects a valid replacement", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        tiny: status("tiny", false, false),
        base: status("base", true, true),
      }),
    );
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, model === "base", true)),
    );

    await deleteLocalTranscriptionModel("tiny");

    expect(setPreferredModel).toHaveBeenCalledWith("base");
    expect(manager.getModelStatus).toHaveBeenCalledWith({
      model: "base",
      preferGpu: false,
      validate: true,
    });
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: false });
  });

  it("keeps the installed state when the backend refuses the delete", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({ tiny: status("tiny", true, true) }),
    });
    manager.deleteModel.mockRejectedValue(new Error("permission denied"));

    await deleteLocalTranscriptionModel("tiny");

    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalled();
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: true, valid: true });
    expect(manager.listModelStatuses).not.toHaveBeenCalled();
    expect(setPreferredModel).not.toHaveBeenCalled();
  });

  it("drops a retained failure along with the artifact it described", async () => {
    seedState({
      modelSize: "base",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelDownloads.tiny =
        downloadSnapshot("failed", {
          jobId: "lost-job",
          error: "network down",
        });
    });
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        // A model with no artifact and no failure has no error to report.
        tiny: {
          ...status("tiny", false, false),
          validationError: null,
        },
        base: status("base", true, true),
      }),
    );

    await deleteLocalTranscriptionModel("tiny");

    const management =
      getAppState().settings.aiTranscription.localModelManagement;
    expect(management.modelDownloads.tiny).toBeUndefined();
    // Nothing is left to report the row as failed, so it reads as never
    // installed rather than showing a retry for a file that is gone.
    expect(
      resolveLocalModelPresentation({
        status: management.modelStatuses.tiny,
        download: management.modelDownloads.tiny,
        deleting: false,
        validating: false,
        statusesLoaded: true,
        active: false,
      }),
    ).toEqual({ kind: "not-installed" });
  });

  it("leaves the saved selection uninstalled when nothing else validates", async () => {
    seedState({
      modelSize: "tiny",
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        tiny: status("tiny", false, false),
        base: status("base", true, true),
      }),
    );
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, model === "base", false)),
    );

    await deleteLocalTranscriptionModel("tiny");

    expect(setPreferredModel).not.toHaveBeenCalled();
    expect(getAppState().settings.aiTranscription.modelSize).toBe("tiny");
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: false, valid: false });
  });
});

describe("downloadLocalTranscriptionModel validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports a transfer that fails validation as a model problem", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", true, false));
    manager.downloadModel.mockImplementation(
      ({ onProgress }: { onProgress?: (s: unknown) => void }) => {
        onProgress?.(downloadSnapshot("completed"));
        return Promise.reject(new Error("ggml_load_failed"));
      },
    );

    await downloadLocalTranscriptionModel("tiny");

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalledWith(
      expect.stringContaining("could not be loaded"),
    );
  });
});

describe("cancelLocalTranscriptionModelDownload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not turn a cancelled attempt into a failure", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    manager.cancelModelDownload.mockResolvedValue({
      ...downloadSnapshot("running"),
      status: "canceled",
    });
    let rejectDownload: ((error: Error) => void) | undefined;
    manager.downloadModel.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectDownload = reject;
        }),
    );

    const download = downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    await cancelLocalTranscriptionModelDownload("tiny");
    rejectDownload?.(new Error("aborted"));
    await download;

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
    expect(vi.mocked(showErrorSnackbar)).not.toHaveBeenCalled();
  });

  it("lets a later attempt fail normally after a cancel", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));

    let rejectFirst: ((error: Error) => void) | undefined;
    manager.downloadModel.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const first = downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    await cancelLocalTranscriptionModelDownload("tiny");
    rejectFirst?.(new Error("aborted"));
    await first;

    manager.downloadModel.mockRejectedValue(new Error("network down"));
    await downloadLocalTranscriptionModel("tiny");

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toMatchObject({ status: "failed", error: "network down" });
  });

  it("keeps the running transfer alive when the backend refuses the cancel", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    manager.cancelModelDownload.mockRejectedValue(new Error("sidecar busy"));
    let report: ((snapshot: unknown) => void) | undefined;
    manager.downloadModel.mockImplementation(
      ({ onProgress }: { onProgress: (snapshot: unknown) => void }) =>
        new Promise(() => {
          report = onProgress;
        }),
    );

    void downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    report?.(downloadSnapshot("running", { progress: 0.2 }));
    await cancelLocalTranscriptionModelDownload("tiny");

    // The snapshot survives the refused cancel, so the next Download press
    // still sees a transfer in progress instead of starting a second one.
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeDefined();
    await downloadLocalTranscriptionModel("tiny");
    expect(manager.downloadModel).toHaveBeenCalledTimes(1);

    report?.(downloadSnapshot("running", { progress: 0.42 }));
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toMatchObject({ progress: 0.42 });
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalledWith(
      expect.stringContaining("sidecar busy"),
    );
  });

  it("leaves a newer attempt alone when an older cancel is refused", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    const pendings: Array<{
      resolve: (snapshot: unknown) => void;
      reject: (error: Error) => void;
    }> = [];
    manager.downloadModel.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          pendings.push({ resolve, reject });
        }),
    );
    let refuseCancel: ((error: Error) => void) | undefined;
    manager.cancelModelDownload.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuseCancel = reject;
        }),
    );

    void downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );

    // The cancel leaves ownership before its request, so the transfer it
    // displaced can settle while the request is still open.
    const cancelling = cancelLocalTranscriptionModelDownload("tiny");
    await vi.waitFor(() =>
      expect(manager.cancelModelDownload).toHaveBeenCalledTimes(1),
    );

    void resumeLocalTranscriptionModelDownload("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(2),
    );

    // The attempt the cancel displaced ends after the resume took the model,
    // so its outcome is parked by a transfer that is no longer on the row.
    pendings[0]?.resolve(status("tiny", false, false));
    await vi.waitFor(() => expect(pendings).toHaveLength(2));

    refuseCancel?.(new Error("sidecar busy"));
    await cancelling;

    // Applying the parked outcome here would report the live transfer as
    // failed and let Retry start a third attempt over it.
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
    expect(vi.mocked(showErrorSnackbar)).toHaveBeenCalledWith(
      expect.stringContaining("sidecar busy"),
    );
  });

  it("keeps a newer cancel's parked failure when an older attempt settles late", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    const pendings: Array<{
      resolve: (snapshot: unknown) => void;
      reject: (error: Error) => void;
    }> = [];
    manager.downloadModel.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          pendings.push({ resolve, reject });
        }),
    );
    manager.cancelModelDownload.mockResolvedValue({});

    void downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    await cancelLocalTranscriptionModelDownload("tiny");

    // A second attempt takes the model while the first request is still open.
    void downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(2),
    );

    let refuseCancel: ((error: Error) => void) | undefined;
    manager.cancelModelDownload.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuseCancel = reject;
        }),
    );
    const cancelling = cancelLocalTranscriptionModelDownload("tiny");
    await vi.waitFor(() =>
      expect(manager.cancelModelDownload).toHaveBeenCalledTimes(2),
    );

    // The second attempt fails while its cancel is open, so it parks that
    // failure, and then the first attempt settles late.
    pendings[1]?.reject(new Error("connection dropped"));
    pendings[0]?.resolve(status("tiny", false, false));

    refuseCancel?.(new Error("sidecar busy"));
    await cancelling;

    // The parked failure the cancel displaced still belongs to the row.
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny?.status,
    ).toBe("failed");
  });

  it("applies a transfer that ended while the cancel was in flight", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(
      statusMap({ tiny: status("tiny", true, true) }),
    );
    manager.getModelStatus.mockResolvedValue(status("tiny", true, true));
    let finishDownload: ((status: unknown) => void) | undefined;
    let refuseCancel: ((error: Error) => void) | undefined;
    manager.downloadModel.mockImplementation(
      ({ onProgress }: { onProgress: (snapshot: unknown) => void }) =>
        new Promise((resolve) => {
          onProgress(downloadSnapshot("running", { progress: 0.9 }));
          finishDownload = resolve;
        }),
    );
    manager.cancelModelDownload.mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuseCancel = reject;
        }),
    );

    const download = downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    const cancel = cancelLocalTranscriptionModelDownload("tiny");
    await vi.waitFor(() =>
      expect(manager.cancelModelDownload).toHaveBeenCalledTimes(1),
    );

    // The poll reports the finished transfer before the cancel answers, so the
    // cancel took the ownership the completion needed.
    finishDownload?.(status("tiny", true, true));
    await download;
    refuseCancel?.(new Error("no active job"));
    await cancel;

    // The refusal means the job had already ended, so the row must not keep
    // reporting a download that stopped.
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
  });

  it("reports a transfer that failed while the cancel was in flight", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    let failDownload: ((error: Error) => void) | undefined;
    let refuseCancel: ((error: Error) => void) | undefined;
    manager.downloadModel.mockImplementation(
      ({ onProgress }: { onProgress: (snapshot: unknown) => void }) =>
        new Promise((_, reject) => {
          onProgress(downloadSnapshot("running", { progress: 0.4 }));
          failDownload = reject;
        }),
    );
    manager.cancelModelDownload.mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuseCancel = reject;
        }),
    );

    const download = downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    const cancel = cancelLocalTranscriptionModelDownload("tiny");
    await vi.waitFor(() =>
      expect(manager.cancelModelDownload).toHaveBeenCalledTimes(1),
    );

    failDownload?.(new Error("stream dropped"));
    await download;
    refuseCancel?.(new Error("no active job"));
    await cancel;

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toMatchObject({ status: "failed", error: "stream dropped" });
  });

  it("ignores a progress report from a transfer the user already cancelled", async () => {
    seedState({ modelSize: "tiny", statuses: statusMap({}) });
    manager.listModelStatuses.mockResolvedValue(statusMap({}));
    manager.getModelStatus.mockResolvedValue(status("tiny", false, false));
    manager.cancelModelDownload.mockResolvedValue(downloadSnapshot("canceled"));
    let report: ((snapshot: unknown) => void) | undefined;
    manager.downloadModel.mockImplementation(
      ({ onProgress }: { onProgress: (snapshot: unknown) => void }) =>
        new Promise(() => {
          report = onProgress;
        }),
    );

    void downloadLocalTranscriptionModel("tiny");
    await vi.waitFor(() =>
      expect(manager.downloadModel).toHaveBeenCalledTimes(1),
    );
    await cancelLocalTranscriptionModelDownload("tiny");
    // The poll for the old job was already in flight when the cancel left.
    report?.(downloadSnapshot("running", { progress: 0.9 }));

    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDownloads
        .tiny,
    ).toBeUndefined();
  });
});

/**
 * A model is a multi-gigabyte download, so a misclick has to be reversible. The
 * timer lives in the actions module because the row, the dialog and the page
 * can all unmount before it fires.
 */
describe("requestLocalTranscriptionModelDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    // A test that leaves a window open would otherwise keep the model pending
    // for every test after it, because the map outlives the fake clock.
    for (const model of LOCAL_WHISPER_MODELS) {
      undoLocalTranscriptionModelDelete(model);
    }
    vi.useRealTimers();
  });

  const seedInstalled = (modelSize = "base") =>
    seedState({
      modelSize,
      statuses: statusMap({
        tiny: status("tiny", true, true),
        base: status("base", true, true),
      }),
    });

  it("waits out the window before the files go", async () => {
    seedInstalled();
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        tiny: status("tiny", false, false),
        base: status("base", true, true),
      }),
    );
    manager.getModelStatus.mockImplementation(
      ({ model }: { model: LocalWhisperModel }) =>
        Promise.resolve(status(model, model === "base", true)),
    );

    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(true);
    expect(manager.deleteModel).not.toHaveBeenCalled();
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDeletes
        .tiny,
    ).toBe(true);
    expect(vi.mocked(showSnackbar)).toHaveBeenCalledWith(
      expect.stringContaining("Whisper Tiny"),
      expect.objectContaining({
        action: expect.objectContaining({
          label: "Undo",
          expiresAt: expect.any(Number),
        }),
      }),
    );

    await vi.advanceTimersByTimeAsync(MODEL_DELETE_UNDO_MS);

    expect(manager.deleteModel).toHaveBeenCalledWith({
      model: "tiny",
      preferGpu: false,
    });
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: false });
  });

  it("keeps the model when Undo is taken inside the window", async () => {
    seedInstalled();

    requestLocalTranscriptionModelDelete("tiny");
    expect(undoLocalTranscriptionModelDelete("tiny")).toBe(true);

    await vi.advanceTimersByTimeAsync(MODEL_DELETE_UNDO_MS * 2);

    expect(manager.deleteModel).not.toHaveBeenCalled();
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelDeletes
        .tiny,
    ).toBe(false);
    expect(
      getAppState().settings.aiTranscription.localModelManagement.modelStatuses
        .tiny,
    ).toMatchObject({ downloaded: true });
  });

  it("refuses a second request for the same model", () => {
    seedInstalled();

    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(true);
    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(false);
    expect(vi.mocked(showSnackbar)).toHaveBeenCalledTimes(1);
  });

  it("refuses a request outside local mode", () => {
    seedInstalled();
    produceAppState((draft) => {
      draft.settings.aiTranscription.mode = "api";
    });

    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(false);
    expect(vi.mocked(showSnackbar)).not.toHaveBeenCalled();
  });

  it("refuses to remove a model while its transfer owns the files", () => {
    seedInstalled();
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelDownloads.tiny =
        downloadSnapshot("running");
    });

    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(false);
    expect(vi.mocked(showSnackbar)).not.toHaveBeenCalled();
  });

  it("keeps a download off a model that is being removed", async () => {
    seedInstalled();

    requestLocalTranscriptionModelDelete("tiny");
    await downloadLocalTranscriptionModel("tiny");

    expect(manager.downloadModel).not.toHaveBeenCalled();
  });

  it("reports Undo as unavailable once the window has closed", async () => {
    seedInstalled();
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({ tiny: status("tiny", false, false) }),
    );
    manager.getModelStatus.mockResolvedValue(status("base", true, true));

    requestLocalTranscriptionModelDelete("tiny");
    await vi.advanceTimersByTimeAsync(MODEL_DELETE_UNDO_MS);

    expect(undoLocalTranscriptionModelDelete("tiny")).toBe(false);
  });

  it("removes the files when the app switched to an API provider inside the window", async () => {
    seedInstalled();
    manager.deleteModel.mockResolvedValue(status("tiny", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        tiny: status("tiny", false, false),
        base: status("base", true, true),
      }),
    );
    manager.getModelStatus.mockResolvedValue(status("base", true, true));

    expect(requestLocalTranscriptionModelDelete("tiny")).toBe(true);
    produceAppState((draft) => {
      draft.settings.aiTranscription.mode = "api";
    });

    await vi.advanceTimersByTimeAsync(MODEL_DELETE_UNDO_MS);

    // The request was accepted while the app was local, so the files go even
    // though the row is no longer on screen to say so.
    expect(manager.deleteModel).toHaveBeenCalledWith({
      model: "tiny",
      preferGpu: false,
    });
  });

  it("does not hand the selection to a model whose delete is waiting", async () => {
    seedInstalled();
    manager.deleteModel.mockResolvedValue(status("base", false, false));
    manager.listModelStatuses.mockResolvedValue(
      statusMap({
        tiny: status("tiny", true, true),
        base: status("base", false, false),
      }),
    );
    manager.getModelStatus.mockResolvedValue(status("tiny", true, true));

    requestLocalTranscriptionModelDelete("tiny");
    await deleteLocalTranscriptionModel("base");

    expect(manager.getModelStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ model: "tiny" }),
    );
    expect(setPreferredModel).not.toHaveBeenCalledWith("tiny");
  });
});
