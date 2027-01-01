import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IntlShape } from "react-intl";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  create: vi.fn(),
  terms: vi.fn(),
  listTerms: vi.fn(),
  notice: vi.fn(),
  error: vi.fn(),
  dictionaryStatus: { current: "success" },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("./dictionary.actions", () => ({ createGlossaryTerms: mocks.create }));
vi.mock("../store", () => ({
  getAppState: () => ({
    dictionary: { status: mocks.dictionaryStatus.current },
  }),
}));
vi.mock("../repos", () => ({
  getTermRepo: () => ({ listTerms: mocks.listTerms }),
}));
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

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const intl = {
  formatMessage: (
    { defaultMessage }: { defaultMessage: string },
    values?: { text?: string },
  ) => defaultMessage.replace("{text}", values?.text ?? ""),
} as IntlShape;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.terms.mockReturnValue([]);
  mocks.listTerms.mockResolvedValue([]);
  mocks.dictionaryStatus.current = "success";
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
    const firstRead = deferred<string | null>();
    const secondRead = deferred<string | null>();
    const pendingWrite = deferred<{
      created: { id: string }[];
      failed: number;
    }>();
    mocks.create.mockReturnValue(pendingWrite.promise);
    mocks.invoke
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise);
    const first = addSelectedTextToDictionary(intl);
    const second = addSelectedTextToDictionary(intl);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    firstRead.resolve(" Quokka ");
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    secondRead.resolve("qUoKkA");
    await second;
    expect(mocks.create).toHaveBeenCalledTimes(1);
    pendingWrite.resolve({ created: [{ id: "a" }], failed: 0 });
    await first;
    expect(mocks.notice).toHaveBeenCalledOnce();
  });

  it("coalesces hotkeys that both pass the duplicate check before either write starts", async () => {
    mocks.create.mockResolvedValue({ created: [{ id: "a" }], failed: 0 });
    const firstRead = deferred<string | null>();
    const secondRead = deferred<string | null>();
    mocks.invoke
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise);
    const first = addSelectedTextToDictionary(intl);
    const second = addSelectedTextToDictionary(intl);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    firstRead.resolve("Quokka");
    secondRead.resolve("quokka");
    await Promise.all([first, second]);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("does not serialize different selections behind one pending write", async () => {
    const firstRead = deferred<string | null>();
    const secondRead = deferred<string | null>();
    const pendingWrite = deferred<{
      created: { id: string }[];
      failed: number;
    }>();
    mocks.create
      .mockReturnValueOnce(pendingWrite.promise)
      .mockResolvedValueOnce({ created: [{ id: "b" }], failed: 0 });
    mocks.invoke
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise);
    const first = addSelectedTextToDictionary(intl);
    const second = addSelectedTextToDictionary(intl);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    firstRead.resolve("Quokka");
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    secondRead.resolve("Platypus");
    await second;
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.notice).toHaveBeenCalledWith('Added "Platypus" to dictionary');
    pendingWrite.resolve({ created: [{ id: "a" }], failed: 0 });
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

  it("treats an unexpected rejection from the write as uncertain without logging its contents", async () => {
    mocks.create.mockRejectedValue(
      new Error("private dictionary value: Quokka"),
    );
    await addSelectedTextToDictionary(intl);
    expect(mocks.notice).toHaveBeenCalledWith(
      expect.stringContaining("may have been added"),
      expect.anything(),
    );
    expect(mocks.error).toHaveBeenCalledWith(
      "Could not confirm dictionary addition.",
    );
    expect(JSON.stringify(mocks.error.mock.calls)).not.toContain("Quokka");
  });

  it("distinguishes selection-read failure without logging native error contents", async () => {
    mocks.invoke.mockRejectedValue(
      new Error("native error included private selection text"),
    );
    await addSelectedTextToDictionary(intl);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith("Could not read selected text.");
    expect(JSON.stringify(mocks.error.mock.calls)).not.toContain(
      "private selection text",
    );
    expect(mocks.notice).toHaveBeenCalledWith("Could not read the selection.", {
      toastType: "error",
      duration: UNCONFIRMED_SELECTION_NOTICE_MS,
    });
  });

  it("asks the database when the dictionary store has not loaded", async () => {
    // A loading or failed load leaves the store empty, so the cheap check
    // cannot see a term that is already persisted.
    mocks.dictionaryStatus.current = "error";
    mocks.listTerms.mockResolvedValue([{ sourceValue: "Quokka" }]);
    await addSelectedTextToDictionary(intl);
    expect(mocks.listTerms).toHaveBeenCalledOnce();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith(
      '"Quokka" is already in your dictionary',
    );
  });

  it("does not read the database once the dictionary store has loaded", async () => {
    mocks.listTerms.mockResolvedValue([{ sourceValue: "Quokka" }]);
    await addSelectedTextToDictionary(intl);
    expect(mocks.listTerms).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledWith(["Quokka"]);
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
