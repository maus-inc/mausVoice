import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import {
  createEmptyLocalTranscriptionModelStatusMap,
  type LocalTranscriptionModelStatusMap,
} from "../state/settings.state";
import { getAppState, produceAppState, setAppState } from "../store";
import type { LocalWhisperModel } from "../utils/local-transcription.utils";
import {
  refreshLocalTranscriptionModelStatuses,
  selectValidLocalTranscriptionFallbackModel,
} from "./settings-local-transcription.actions";

const { manager, setPreferredModel } = vi.hoisted(() => ({
  manager: {
    listModelStatuses: vi.fn(),
    getModelStatus: vi.fn(),
    deleteModel: vi.fn(),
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
vi.mock("./app.actions", () => ({ showErrorSnackbar: vi.fn() }));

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
