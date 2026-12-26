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
    invokeMock.mockResolvedValueOnce(41).mockResolvedValueOnce(local);
    await expect(
      new LocalTermRepo().createTermsAtomically(terms),
    ).resolves.toEqual(terms);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "get_local_data_write_generation",
    );
    expect(invokeMock).toHaveBeenNthCalledWith(2, "term_create_batch", {
      terms: local,
      generation: 41,
    });
  });

  it("propagates uncertain failures without retrying", async () => {
    invokeMock
      .mockResolvedValueOnce(41)
      .mockRejectedValueOnce(new Error("response lost"));
    await expect(
      new LocalTermRepo().createTermsAtomically(terms),
    ).rejects.toThrow("response lost");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("does not send a batch if the generation request fails", async () => {
    invokeMock.mockRejectedValueOnce(new Error("generation unavailable"));
    await expect(
      new LocalTermRepo().createTermsAtomically(terms),
    ).rejects.toThrow("generation unavailable");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("get_local_data_write_generation");
  });

  it("fences a single term with the captured native generation", async () => {
    const local = {
      ...terms[0],
      createdAt: Date.parse(terms[0].createdAt),
      createdByUserId: "",
      isDeleted: false,
    };
    invokeMock.mockResolvedValueOnce(41).mockResolvedValueOnce(local);
    await expect(new LocalTermRepo().createTerm(terms[0])).resolves.toEqual(
      terms[0],
    );
    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "get_local_data_write_generation",
    );
    expect(invokeMock).toHaveBeenNthCalledWith(2, "term_create", {
      term: local,
      generation: 41,
    });
  });

  it("captures the native generation before an update", async () => {
    const local = {
      ...terms[0],
      createdAt: Date.parse(terms[0].createdAt),
      createdByUserId: "",
      isDeleted: false,
    };
    invokeMock.mockResolvedValueOnce(41).mockResolvedValueOnce(local);
    await expect(new LocalTermRepo().updateTerm(terms[0])).resolves.toEqual(
      terms[0],
    );
    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "get_local_data_write_generation",
    );
    expect(invokeMock).toHaveBeenNthCalledWith(2, "term_update", {
      term: local,
      generation: 41,
    });
  });

  it("captures the native generation before a delete", async () => {
    invokeMock.mockResolvedValueOnce(42).mockResolvedValueOnce(undefined);
    await expect(
      new LocalTermRepo().deleteTerm("one"),
    ).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "get_local_data_write_generation",
    );
    expect(invokeMock).toHaveBeenNthCalledWith(2, "term_delete", {
      id: "one",
      generation: 42,
    });
  });

  it.each(["update", "delete"] as const)(
    "does not dispatch %s when generation capture fails",
    async (operation) => {
      invokeMock.mockRejectedValueOnce(new Error("generation unavailable"));
      const repo = new LocalTermRepo();
      const result =
        operation === "update"
          ? repo.updateTerm(terms[0])
          : repo.deleteTerm("one");
      await expect(result).rejects.toThrow("generation unavailable");
      expect(invokeMock).toHaveBeenCalledTimes(1);
    },
  );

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
    invokeMock.mockResolvedValueOnce(41).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const write = new LocalTermRepo().createTermsAtomically(terms);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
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
