// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider, useIntl } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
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

ensureUiHarness();

it("does not let an earlier save close a reopened editor or start twice", async () => {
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

    act(() => editor.setFinalDraft("second correction"));
    mocks.save.mockRejectedValueOnce(new Error("save failed"));
    await act(async () => editor.handleSaveFinal());
    expect(editor.isEditingFinal).toBe(true);
    expect(editor.finalDraft).toBe("second correction");
    expect(editor.isSavingFinal).toBe(false);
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
