// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";
import { LocalTermRepo } from "./term.repo";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));

const terms = ["one", "two"].map((id) => ({
  id,
  createdAt: "2026-01-01T00:00:00.000Z",
  sourceValue: id,
  destinationValue: "",
  isReplacement: false,
}));

describe("LocalTermRepo batch", () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    invokeMock.mockReset();
  });

  it("sends one native batch and converts returned terms in order", async () => {
    const local = terms.map((term) => ({
      ...term,
      createdAt: Date.parse(term.createdAt),
      createdByUserId: "",
      isDeleted: false,
    }));
    invokeMock.mockResolvedValueOnce(local);
    await expect(
      new LocalTermRepo().createTermsAtomically(terms),
    ).resolves.toEqual(terms);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("term_create_batch", {
      terms: local,
    });
  });

  it("propagates uncertain failures without retrying", async () => {
    invokeMock.mockRejectedValueOnce(new Error("response lost"));
    await expect(
      new LocalTermRepo().createTermsAtomically(terms),
    ).rejects.toThrow("response lost");
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("blocks a batch during clear", async () => {
    const release = await beginLocalDataClear();
    try {
      await expect(
        new LocalTermRepo().createTermsAtomically(terms),
      ).rejects.toThrow("Local data is being cleared.");
      expect(invokeMock).not.toHaveBeenCalled();
    } finally {
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    }
  });

  it("holds the write lease until the batch invocation settles", async () => {
    let resolve!: (value: unknown) => void;
    invokeMock.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const write = new LocalTermRepo().createTermsAtomically(terms);
    let clearAcquired = false;
    const clear = beginLocalDataClear().then((release) => {
      clearAcquired = true;
      return release;
    });
    await Promise.resolve();
    expect(clearAcquired).toBe(false);
    resolve([]);
    await write;
    const release = await clear;
    expect(clearAcquired).toBe(true);
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    release();
  });
});
