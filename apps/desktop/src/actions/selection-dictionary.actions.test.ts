import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IntlShape } from "react-intl";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  create: vi.fn(),
  terms: vi.fn(),
  notice: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("./dictionary.actions", () => ({ createGlossaryTerms: mocks.create }));
vi.mock("../store", () => ({ getAppState: () => ({}) }));
vi.mock("../utils/app.utils", () => ({ collectTermValues: mocks.terms }));
vi.mock("../utils/overlay.utils", () => ({
  sendPillFlashMessage: mocks.notice,
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ error: mocks.error }),
}));

import {
  addSelectedTextToDictionary,
  UNCONFIRMED_SELECTION_NOTICE_MS,
} from "./selection-dictionary.actions";

const intl = {
  formatMessage: (
    { defaultMessage }: { defaultMessage: string },
    values?: { text?: string },
  ) => defaultMessage.replace("{text}", values?.text ?? ""),
} as IntlShape;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.terms.mockReturnValue([]);
  mocks.invoke.mockResolvedValue("  Quokka  ");
});

describe("selection dictionary hotkey", () => {
  it("confirms a successful write and trims the selection", async () => {
    mocks.create.mockResolvedValue({ created: [{ id: "a" }], failed: 0 });
    await addSelectedTextToDictionary(intl);
    expect(mocks.invoke).toHaveBeenCalledWith("get_selected_text");
    expect(mocks.create).toHaveBeenCalledWith(["Quokka"]);
    expect(mocks.notice).toHaveBeenCalledWith('Added "Quokka" to dictionary');
  });

  it("coalesces simultaneous hotkeys for the same normalized selection", async () => {
    let finish!: (result: {
      created: { id: string }[];
      failed: number;
    }) => void;
    const pending = new Promise<{ created: { id: string }[]; failed: number }>(
      (resolve) => {
        finish = resolve;
      },
    );
    mocks.create.mockReturnValue(pending);
    mocks.invoke
      .mockResolvedValueOnce(" Quokka ")
      .mockResolvedValueOnce("qUoKkA");
    const first = addSelectedTextToDictionary(intl);
    const second = addSelectedTextToDictionary(intl);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalled());
    // Let both selected-text reads resume before resolving the write.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const callsWhilePending = mocks.create.mock.calls.length;
    finish({ created: [{ id: "a" }], failed: 0 });
    await Promise.all([first, second]);
    expect(callsWhilePending).toBe(1);
  });

  it("does not serialize different selections behind one pending write", async () => {
    let finish!: (value: { created: { id: string }[]; failed: number }) => void;
    const pending = new Promise<{ created: { id: string }[]; failed: number }>(
      (resolve) => {
        finish = resolve;
      },
    );
    mocks.create
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ created: [{ id: "b" }], failed: 0 });
    mocks.invoke
      .mockResolvedValueOnce("Quokka")
      .mockResolvedValueOnce("Platypus");
    const first = addSelectedTextToDictionary(intl);
    const second = addSelectedTextToDictionary(intl);
    await second;
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.notice).toHaveBeenCalledWith('Added "Platypus" to dictionary');
    finish({ created: [{ id: "a" }], failed: 0 });
    await first;
  });

  it("releases its in-flight guard when a write rejects", async () => {
    mocks.create
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce({ created: [{ id: "a" }], failed: 0 });
    await addSelectedTextToDictionary(intl);
    // This deliberately characterizes the limitation, not a safe retry: the
    // state-only duplicate check cannot establish whether the first write won.
    await addSelectedTextToDictionary(intl);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.notice).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("may have been added"),
      expect.anything(),
    );
  });

  it("warns without inviting a retry when the write response is unconfirmed", async () => {
    mocks.create.mockResolvedValue({ created: [], failed: 1 });
    await addSelectedTextToDictionary(intl);
    expect(mocks.notice).toHaveBeenCalledWith(
      "Check your dictionary; the selection may have been added.",
      { toastType: "error", duration: UNCONFIRMED_SELECTION_NOTICE_MS },
    );
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it("does not report success if a result is mixed", async () => {
    mocks.create.mockResolvedValue({ created: [{ id: "a" }], failed: 1 });
    await addSelectedTextToDictionary(intl);
    expect(mocks.notice).toHaveBeenCalledWith(
      expect.stringContaining("may have been added"),
      expect.anything(),
    );
  });

  it("treats an unexpected rejection from the write as uncertain", async () => {
    mocks.create.mockRejectedValue(new Error("response lost"));
    await addSelectedTextToDictionary(intl);
    expect(mocks.notice).toHaveBeenCalledWith(
      expect.stringContaining("may have been added"),
      expect.anything(),
    );
    expect(mocks.error).toHaveBeenCalled();
  });

  it("distinguishes selection-read failure before any write", async () => {
    mocks.invoke.mockRejectedValue(new Error("selection unavailable"));
    await addSelectedTextToDictionary(intl);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith("Could not read the selection.", {
      toastType: "error",
      duration: UNCONFIRMED_SELECTION_NOTICE_MS,
    });
  });

  it("does not write existing, empty, or oversized selections", async () => {
    mocks.terms.mockReturnValue(["quokka"]);
    await addSelectedTextToDictionary(intl);
    expect(mocks.notice).toHaveBeenCalledWith(
      '"Quokka" is already in your dictionary',
    );
    mocks.invoke
      .mockResolvedValueOnce("  ")
      .mockResolvedValueOnce("x".repeat(201));
    await addSelectedTextToDictionary(intl);
    await addSelectedTextToDictionary(intl);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenLastCalledWith(
      "The selection is too long to add to the dictionary.",
    );
  });
});
