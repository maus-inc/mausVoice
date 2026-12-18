// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider, useIntl } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { UnconfirmedTranscriptSaveError } from "../../utils/transcript-save-error";
import {
  useFinalTranscriptEditor,
  type FinalTranscriptEditor,
} from "./use-final-transcript-editor";

const mocks = vi.hoisted(() => ({ save: vi.fn(), notify: vi.fn() }));
vi.mock("../../actions/auto-learn.actions", () => ({
  saveCorrectedTranscript: mocks.save,
}));
vi.mock("../../actions/app.actions", () => ({
  showSnackbar: mocks.notify,
  showErrorSnackbar: mocks.notify,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

it("does not let an earlier save close a reopened editor or start twice", async () => {
  mocks.notify.mockReset();
  let resolve!: (value: {
    learnedTerms: string[];
    failedTerms: number;
    dictionarySuppressed: boolean;
  }) => void;
  mocks.save.mockReset().mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  let editor!: FinalTranscriptEditor;
  const Probe = ({ open, id }: { open: boolean; id: string }) => {
    editor = useFinalTranscriptEditor({
      transcriptionId: id,
      open,
      finalTranscriptText: id === "first" ? "first text" : "second text",
      intl: useIntl(),
    });
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean, id: string) =>
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en" },
          createElement(Probe, { open, id }),
        ),
      ),
    );
  try {
    render(true, "first");
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("first correction"));
    act(() => {
      void editor.handleSaveFinal();
      void editor.handleSaveFinal();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    render(false, "first");
    render(true, "second");
    act(() => editor.startEditingFinal());
    expect(editor.isEditingFinal).toBe(true);
    await act(async () =>
      resolve({
        learnedTerms: [],
        failedTerms: 0,
        dictionarySuppressed: false,
      }),
    );
    expect(editor.isEditingFinal).toBe(true);
    expect(editor.finalDraft).toBe("second text");
    expect(editor.isSavingFinal).toBe(false);
    expect(editor.saveFeedback).toEqual({
      message: "Transcript updated",
      mode: "success",
      earlier: true,
    });
    expect(mocks.notify).not.toHaveBeenCalled();

    act(() => editor.setFinalDraft("second correction"));
    mocks.save.mockRejectedValueOnce(new Error("save failed"));
    await act(async () => editor.handleSaveFinal());
    expect(editor.isEditingFinal).toBe(true);
    expect(editor.finalDraft).toBe("second correction");
    expect(editor.isSavingFinal).toBe(false);
    expect(editor.saveFeedback).toEqual({
      message: "Error: save failed",
      mode: "error",
      earlier: false,
    });
    expect(mocks.notify).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({
      learnedTerms: [],
      failedTerms: 0,
      dictionarySuppressed: false,
    });
    await act(async () => editor.handleSaveFinal());
    expect(mocks.save).toHaveBeenCalledTimes(3);
    expect(editor.isEditingFinal).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(["success", "failure"] as const)(
  "reports a %s globally when the details dialog has closed",
  async (result) => {
    let resolve!: (value: {
      learnedTerms: string[];
      failedTerms: number;
      dictionarySuppressed: boolean;
    }) => void;
    let reject!: (reason: Error) => void;
    mocks.save.mockReset().mockImplementation(
      () =>
        new Promise((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    mocks.notify.mockReset();
    let editor!: FinalTranscriptEditor;
    const Probe = ({ open }: { open: boolean }) => {
      editor = useFinalTranscriptEditor({
        transcriptionId: "first",
        open,
        finalTranscriptText: "first text",
        intl: useIntl(),
      });
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = (open: boolean) =>
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en" },
            createElement(Probe, { open }),
          ),
        ),
      );
    try {
      render(true);
      act(() => editor.startEditingFinal());
      act(() => editor.setFinalDraft("corrected text"));
      act(() => {
        void editor.handleSaveFinal();
      });
      render(false);
      await act(async () => {
        if (result === "success")
          resolve({
            learnedTerms: [],
            failedTerms: 0,
            dictionarySuppressed: false,
          });
        else reject(new Error("old failure"));
      });
      expect(editor.saveFeedback).toBeNull();
      if (result === "success")
        expect(mocks.notify).toHaveBeenCalledWith("Transcript updated", {
          mode: "success",
        });
      else expect(mocks.notify).toHaveBeenCalledWith("Error: old failure");
      render(true);
      expect(editor.saveFeedback).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);

it("keeps a reopened draft and identifies an earlier failed save", async () => {
  let reject!: (reason: Error) => void;
  mocks.save.mockReset().mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  mocks.notify.mockReset();
  let editor!: FinalTranscriptEditor;
  const Probe = ({ open }: { open: boolean }) => {
    editor = useFinalTranscriptEditor({
      transcriptionId: "first",
      open,
      finalTranscriptText: "saved text",
      intl: useIntl(),
    });
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en" },
          createElement(Probe, { open }),
        ),
      ),
    );
  try {
    render(true);
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("old correction"));
    act(() => {
      void editor.handleSaveFinal();
    });
    render(false);
    render(true);
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("new draft"));
    await act(async () => reject(new Error("old failure")));
    expect(editor.isEditingFinal).toBe(true);
    expect(editor.finalDraft).toBe("new draft");
    expect(editor.saveFeedback).toEqual({
      message: "Error: old failure",
      mode: "error",
      earlier: true,
    });
    expect(mocks.notify).not.toHaveBeenCalled();
    act(() => editor.clearSaveFeedback());
    expect(editor.saveFeedback).toBeNull();
    expect(editor.finalDraft).toBe("new draft");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("blocks saving a newer draft for the same transcript when an earlier write is unconfirmed", async () => {
  let reject!: (reason: Error) => void;
  mocks.save.mockReset().mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  let editor!: FinalTranscriptEditor;
  const Probe = ({ open }: { open: boolean }) => {
    editor = useFinalTranscriptEditor({
      transcriptionId: "tx",
      open,
      finalTranscriptText: "original",
      intl: useIntl(),
    });
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en" },
          createElement(Probe, { open }),
        ),
      ),
    );
  try {
    render(true);
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("earlier"));
    act(() => {
      void editor.handleSaveFinal();
    });
    render(false);
    render(true);
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("newer"));
    await act(async () =>
      reject(new UnconfirmedTranscriptSaveError(new Error("response lost"))),
    );
    expect(editor.isSaveUnconfirmed).toBe(true);
    expect(editor.finalDraft).toBe("newer");
    act(() => editor.cancelEditingFinal());
    expect(editor.isEditingFinal).toBe(true);
    expect(editor.finalDraft).toBe("newer");
    await act(async () => editor.handleSaveFinal());
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(editor.saveFeedback).toMatchObject({
      mode: "error",
      earlier: true,
      message: expect.stringContaining("may still be saved"),
    });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each([
  { learnedTerms: [], failedTerms: 1 },
  { learnedTerms: ["confirmed"], failedTerms: 1 },
  { learnedTerms: [], failedTerms: null },
])(
  "reports uncertain auto-learn outcomes without asserting failure (%j)",
  async ({ learnedTerms, failedTerms }) => {
    mocks.save.mockReset().mockResolvedValue({
      learnedTerms,
      failedTerms,
      dictionarySuppressed: false,
    });
    let editor!: FinalTranscriptEditor;
    const Probe = () => {
      editor = useFinalTranscriptEditor({
        transcriptionId: "tx",
        open: true,
        finalTranscriptText: "original",
        intl: useIntl(),
      });
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(IntlProvider, { locale: "en" }, createElement(Probe)),
        ),
      );
      act(() => editor.startEditingFinal());
      act(() => editor.setFinalDraft("corrected"));
      await act(async () => editor.handleSaveFinal());
      expect(editor.saveFeedback).toEqual({
        message:
          "Transcript updated. Check your dictionary; some words may have been added.",
        mode: "error",
        earlier: false,
      });
      expect(editor.isEditingFinal).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);

it.each(["before close", "while closed", "after switching"])(
  "remembers an unconfirmed transcript within the mounted editor when rejection occurs %s",
  async (when) => {
    let reject!: (reason: Error) => void;
    mocks.save.mockReset().mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    let editor!: FinalTranscriptEditor;
    const Probe = ({ open, id }: { open: boolean; id: string }) => {
      editor = useFinalTranscriptEditor({
        transcriptionId: id,
        open,
        finalTranscriptText: "original",
        intl: useIntl(),
      });
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = (open: boolean, id: string) =>
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en" },
            createElement(Probe, { open, id }),
          ),
        ),
      );
    try {
      render(true, "first");
      act(() => editor.startEditingFinal());
      act(() => editor.setFinalDraft("first draft"));
      act(() => {
        void editor.handleSaveFinal();
      });
      if (when !== "before close") render(false, "first");
      if (when === "after switching") render(true, "second");
      await act(async () =>
        reject(new UnconfirmedTranscriptSaveError(new Error("lost"))),
      );
      if (when === "before close") render(false, "first");
      if (when === "after switching") {
        expect(editor.isSaveUnconfirmed).toBe(false);
        act(() => editor.startEditingFinal());
        act(() => editor.setFinalDraft("second draft"));
        expect(editor.isEditingFinal).toBe(true);
        expect(editor.finalDraft).toBe("second draft");
      }
      render(true, "first");
      expect(editor.isSaveUnconfirmed).toBe(true);
      expect(editor.saveFeedback?.message).toContain("may still be saved");
      act(() => editor.startEditingFinal());
      expect(editor.isEditingFinal).toBe(false);
      await act(async () => editor.handleSaveFinal());
      expect(mocks.save).toHaveBeenCalledTimes(1);
      render(true, "second");
      expect(editor.isSaveUnconfirmed).toBe(false);
      act(() => editor.startEditingFinal());
      expect(editor.isEditingFinal).toBe(true);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);

it.each(["success", "unconfirmed"] as const)(
  "reports an outstanding %s globally if the editor unmounts",
  async (result) => {
    let resolve!: (value: {
      learnedTerms: string[];
      failedTerms: number;
      dictionarySuppressed: boolean;
    }) => void;
    let reject!: (reason: Error) => void;
    mocks.save.mockReset().mockImplementation(
      () =>
        new Promise((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    mocks.notify.mockReset();
    let editor!: FinalTranscriptEditor;
    const Probe = () => {
      editor = useFinalTranscriptEditor({
        transcriptionId: "first",
        open: true,
        finalTranscriptText: "original",
        intl: useIntl(),
      });
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(IntlProvider, { locale: "en" }, createElement(Probe)),
        ),
      );
      act(() => editor.startEditingFinal());
      act(() => editor.setFinalDraft("correction"));
      act(() => {
        void editor.handleSaveFinal();
      });
      act(() => root.unmount());
      await act(async () => {
        if (result === "success")
          resolve({
            learnedTerms: [],
            failedTerms: 0,
            dictionarySuppressed: false,
          });
        else reject(new UnconfirmedTranscriptSaveError(new Error("lost")));
      });
      if (result === "success")
        expect(mocks.notify).toHaveBeenCalledWith("Transcript updated", {
          mode: "success",
        });
      else
        expect(mocks.notify).toHaveBeenCalledWith(
          "A transcript may still be saved. Saving it again may overwrite changes.",
        );
    } finally {
      host.remove();
    }
  },
);

it("keeps an open StrictMode editor as the recipient of its own save result", async () => {
  mocks.save.mockReset().mockResolvedValue({
    learnedTerms: [],
    failedTerms: 0,
    dictionarySuppressed: false,
  });
  mocks.notify.mockReset();
  let editor!: FinalTranscriptEditor;
  const Probe = () => {
    editor = useFinalTranscriptEditor({
      transcriptionId: "tx",
      open: true,
      finalTranscriptText: "original",
      intl: useIntl(),
    });
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(IntlProvider, { locale: "en" }, createElement(Probe)),
        ),
      ),
    );
    act(() => editor.startEditingFinal());
    act(() => editor.setFinalDraft("correction"));
    await act(async () => editor.handleSaveFinal());
    expect(editor.saveFeedback?.message).toBe("Transcript updated");
    expect(mocks.notify).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
