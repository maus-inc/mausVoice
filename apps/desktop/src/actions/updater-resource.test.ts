import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  close: vi.fn((_rid: number): Promise<void> => Promise.resolve(undefined)),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  Channel: class {
    onmessage?: unknown;
  },
  Resource: class {
    constructor(readonly rid: number) {}
    close() {
      return mocks.close(this.rid);
    }
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
import {
  checkForUpdate,
  closeAvailableUpdate,
  downloadAvailableUpdate,
  hasAvailableUpdate,
  installDownloadedUpdate,
  UPDATER_DOWNLOAD_EVENT,
} from "../../../../packages/desktop-utils/src/updater";

type ProgressHandler = (event: {
  payload: {
    operation: number;
    downloadedBytes: number;
    totalBytes: number | null;
  };
}) => void;

let progressHandler: ProgressHandler | null = null;

mocks.listen.mockImplementation(
  (_event: string, handler: ProgressHandler): Promise<() => void> => {
    progressHandler = handler;
    return Promise.resolve(() => {
      progressHandler = null;
    });
  },
);

afterEach(async () => {
  await closeAvailableUpdate();
  vi.clearAllMocks();
  progressHandler = null;
});

const metadata = (rid: number) => ({
  rid,
  currentVersion: "0.1.6",
  version: "0.1.7",
  rawJson: {},
});

it("detaches the old resource before awaiting close so it cannot erase a newer offer", async () => {
  mocks.invoke.mockResolvedValueOnce(metadata(1));
  await checkForUpdate("linux");
  let finish!: () => void;
  mocks.close.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const closing = closeAvailableUpdate();
  const visibleWhileClosing = hasAvailableUpdate();
  mocks.invoke.mockResolvedValueOnce(metadata(2));
  await checkForUpdate("linux");
  finish();
  await closing;
  expect(visibleWhileClosing).toBe(false);
  expect(hasAvailableUpdate()).toBe(true);
  expect(mocks.close.mock.calls).toEqual([[1]]);
});

it("downloads the retained offer and installs the package it produced", async () => {
  mocks.invoke.mockResolvedValueOnce(metadata(2));
  await checkForUpdate("linux");
  mocks.invoke.mockResolvedValueOnce({ bytesRid: 9 });

  const outcome = await downloadAvailableUpdate(4);
  expect(outcome).toEqual({ status: "completed", bytesRid: 9 });
  expect(mocks.invoke).toHaveBeenLastCalledWith("updater_download", {
    rid: 2,
    operation: 4,
  });

  await installDownloadedUpdate(9);
  expect(mocks.invoke).toHaveBeenLastCalledWith("updater_install", {
    updateRid: 2,
    bytesRid: 9,
  });
});

it("reports a cancelled transfer as cancelled, with no package to install", async () => {
  mocks.invoke.mockResolvedValueOnce(metadata(3));
  await checkForUpdate("linux");
  mocks.invoke.mockResolvedValueOnce({ bytesRid: null });

  await expect(downloadAvailableUpdate(5)).resolves.toEqual({
    status: "cancelled",
  });
});

it("listens for progress before invoking and stops listening afterwards", async () => {
  mocks.invoke.mockResolvedValueOnce(metadata(6));
  await checkForUpdate("linux");
  mocks.invoke.mockImplementationOnce(() => {
    // A chunk can arrive before the command's own promise settles; the
    // listener has to be attached by then or the first of the bar's movement
    // is lost.
    expect(progressHandler).not.toBeNull();
    progressHandler?.({
      payload: { operation: 7, downloadedBytes: 512, totalBytes: 2048 },
    });
    return Promise.resolve({ bytesRid: 11 });
  });

  const progress = vi.fn();
  await downloadAvailableUpdate(7, { onProgress: progress });

  expect(mocks.listen).toHaveBeenCalledWith(
    UPDATER_DOWNLOAD_EVENT,
    expect.anything(),
  );
  expect(progress).toHaveBeenCalledWith(512, 2048);
  expect(progressHandler).toBeNull();
});

it("ignores progress from an operation it does not own", async () => {
  mocks.invoke.mockResolvedValueOnce(metadata(8));
  await checkForUpdate("linux");
  mocks.invoke.mockResolvedValueOnce({ bytesRid: 12 });

  const progress = vi.fn();
  const download = downloadAvailableUpdate(9, { onProgress: progress });
  progressHandler?.({
    payload: { operation: 8, downloadedBytes: 99, totalBytes: 100 },
  });
  progressHandler?.({
    payload: { operation: 9, downloadedBytes: 10, totalBytes: 100 },
  });
  await download;

  expect(progress).toHaveBeenCalledTimes(1);
  expect(progress).toHaveBeenCalledWith(10, 100);
});

it("refuses to download when no offer is retained", async () => {
  await expect(downloadAvailableUpdate(1)).rejects.toThrow(
    "No available update to download",
  );
  expect(mocks.invoke).not.toHaveBeenCalled();
});
