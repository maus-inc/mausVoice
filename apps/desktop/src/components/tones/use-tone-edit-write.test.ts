// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tone } from "@maus-inc/types";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const upsertToneMock = vi.hoisted(() => vi.fn());
const getAppStateMock = vi.hoisted(() => vi.fn());

vi.mock("../../actions/tone.actions", () => ({
  upsertTone: upsertToneMock,
  deleteTone: vi.fn(),
}));
vi.mock("../../store", () => ({ getAppState: getAppStateMock }));

import { useToneEditWrite } from "./use-tone-edit-write";

const tone = {
  id: "t1",
  name: "Warm",
  promptTemplate: "be warm",
  isSystem: false,
} as unknown as Tone;

const draft = {
  name: "Warm",
  prompt: "be warm",
  category: "",
  outputLength: "",
  exampleInputOutput: "",
} as never;

describe("useToneEditWrite", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    upsertToneMock.mockReset();
    upsertToneMock.mockResolvedValue(tone);
    getAppStateMock.mockReturnValue({ toneById: { t1: tone } });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("saves an edit without activating the edited style", async () => {
    const onClose = vi.fn();
    let write: ReturnType<typeof useToneEditWrite> | null = null;
    const Probe = () => {
      write = useToneEditWrite({
        tone,
        onClose,
        draft,
        baseline: tone,
        trimmedName: "Warm",
        trimmedPrompt: "be warm",
        isValid: true,
        hasChanges: true,
      });
      return null;
    };

    act(() => {
      root.render(createElement(Probe));
    });
    await act(async () => {
      await write!.handleSave();
    });

    expect(upsertToneMock).toHaveBeenCalledTimes(1);
    expect(upsertToneMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1" }),
      { activate: false },
    );
    expect(onClose).toHaveBeenCalled();
  });
});
